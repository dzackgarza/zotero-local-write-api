"""Deterministic live proof of the public merge_items native delegation.

The stateful workflow proves a small create/note/tag/merge/restore/trash path
with generated labels. This module pins the separating cases that a native
merge must handle: a chosen master, a source-only collection, relations from
another item, notes that mention item and attachment keys, matching and
distinct annotated PDFs, automatic-to-manual tag promotion, exact transfer
counters, and one transaction failure with no committed mutation.

Every mutation goes through the add-on's public /write or /attach endpoint.
Read-back uses Zotero's built-in read-only local API plus the public
run_javascript operation for state the read API does not expose (tag types,
embedded annotations, deleted flags on attachments, and cache reload after the
injected transaction rollback). A success response is never treated as proof.
"""

from __future__ import annotations

import base64
import json
import uuid
from typing import Any

import schemathesis

from tests.schemathesis import contract, helpers


_SCHEMA = schemathesis.openapi.from_path(str(contract._SPEC_PATH))
_WRITE = _SCHEMA["/write"]["POST"]

_MERGE_FIELDS = (
    "key",
    "itemType",
    "title",
    "date",
    "dateAdded",
    "parentItem",
    "collections",
    "tags",
    "relations",
    "note",
    "linkMode",
    "filename",
    "md5",
    "deleted",
)


def _write(body: dict[str, Any]) -> dict[str, Any]:
    """Validate a /write body, send it, validate the response, and require success."""
    contract.validate_write_body(body)
    case = _WRITE.Case(body=body, media_type="application/json")
    response = case.call_and_validate(base_url=helpers.base_url(), timeout=60)
    payload = response.json()
    assert response.status_code == 200, f"write failed: {payload!r}"
    assert payload.get("success") is True, f"write not successful: {payload!r}"
    return payload


def _write_expecting_error(body: dict[str, Any], status: int) -> dict[str, Any]:
    """Send a deliberately failing /write body after validating its request schema.

    Schemathesis reports every declared 5xx as a server error during response
    validation, so this expected-failure witness checks the declared status and
    the error envelope directly instead.
    """
    contract.validate_write_body(body)
    case = _WRITE.Case(body=body, media_type="application/json")
    response = case.call(base_url=helpers.base_url(), timeout=60)
    assert response.status_code == status, f"expected HTTP {status}: {response.text!r}"
    return response.json()


def _attach(body: dict[str, Any]) -> dict[str, Any]:
    response = helpers.request_json(
        "POST", f"{helpers.base_url()}/attach", payload=body, timeout=60
    )
    assert response.get("success") is True, f"attach not successful: {response!r}"
    return response


def _js(code: str) -> Any:
    return _write({"operation": "run_javascript", "code": code})["details"]["result"]


def _item_uri(key: str) -> str:
    return _js(
        "const lib = Zotero.Libraries.userLibraryID;"
        f"return Zotero.URI.getItemURI(Zotero.Items.getByLibraryAndKey(lib, '{key}'));"
    )


def _reload_items(keys: list[str]) -> list[int]:
    """Reload cached Zotero objects from the database after a rolled-back transaction."""
    return _js(
        "const lib = Zotero.Libraries.userLibraryID;"
        f"const ids = {json.dumps(keys)}.map("
        "key => Zotero.Items.getByLibraryAndKey(lib, key).id);"
        "await Zotero.Items.reload(ids, null, true);"
        "return ids;"
    )


def _child_keys(item_key: str) -> list[str]:
    return sorted(child["key"] for child in helpers.get_children(item_key))


def _pdf_bytes(text: str, *, annotation: str) -> bytes:
    """Build a minimal extractable PDF, optionally with an embedded highlight."""
    if annotation not in ("plain", "highlight"):
        raise ValueError(f"unknown annotation mode: {annotation}")
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    content = f"BT /F1 10 Tf 20 180 Td ({escaped}) Tj ET".encode("ascii")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        (
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] "
            "/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R"
            + (" /Annots [6 0 R]" if annotation == "highlight" else "")
            + " >>"
        ).encode("ascii"),
        b"<< /Length "
        + str(len(content)).encode("ascii")
        + b" >>\nstream\n"
        + content
        + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    if annotation == "highlight":
        objects.append(
            b"<< /Type /Annot /Subtype /Highlight /Rect [20 170 120 185] "
            b"/QuadPoints [20 185 120 185 20 170 120 170] "
            b"/C [1 1 0] /F 4 /Contents (source annotation) >>"
        )

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode("ascii")
    out += b"0000000000 65535 f \n"
    out += b"".join(f"{offset:010d} 00000 n \n".encode("ascii") for offset in offsets[1:])
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref}\n%%EOF\n"
    ).encode("ascii")
    return bytes(out)


def _base64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _fixture(
    label: str,
    *,
    source_match_annotation: str = "highlight",
    target_match_annotation: str = "plain",
) -> dict[str, Any]:
    """Create an isolated genuine Zotero merge fixture through public endpoints.

    The matching attachments' annotation modes select Zotero's native survivor:
    an annotated source attachment displaces an unannotated target attachment,
    while two unannotated attachments leave the target attachment in place.
    """
    uid = uuid.uuid4().hex[:12]
    items: list[str] = []
    collections: list[str] = []
    fixture: dict[str, Any] = {
        "items": items,
        "collections": collections,
        "uid": uid,
    }

    def create_item(title: str, date: str) -> str:
        key = _write(
            {
                "operation": "create_item",
                "item_type": "book",
                "fields": {"title": title, "date": date},
            }
        )["item_key"]
        items.append(key)
        return key

    def add_attachment(parent: str, title: str, name: str, data: bytes) -> str:
        key = _attach(
            {
                "item_key": parent,
                "title": title,
                "file_name": name,
                "file_bytes_base64": _base64(data),
            }
        )["attachment_key"]
        items.append(key)
        return key

    collection = _write(
        {"operation": "create_collection", "name": f"native-merge-{label}-{uid}"}
    )["details"]["collection_key"]
    collections.append(collection)

    source = create_item(f"native-{label}-source-{uid}", "1999-01-01")
    target = create_item(f"native-{label}-target-{uid}", "2020-01-01")
    third = create_item(f"native-{label}-third-{uid}", "")
    shared = create_item(f"native-{label}-shared-{uid}", "")
    creation_dates = _js(
        "const lib = Zotero.Libraries.userLibraryID;"
        "const get = key => Zotero.Items.getByLibraryAndKey(lib, key);"
        f"get('{source}').setField('dateAdded', '2001-01-01 00:00:00');"
        f"get('{target}').setField('dateAdded', '2002-01-01 00:00:00');"
        f"await Promise.all(['{source}', '{target}'].map(key => get(key).saveTx()));"
        f"return {{source: get('{source}').dateAdded, target: get('{target}').dateAdded}};"
    )
    assert creation_dates == {
        "source": "2001-01-01 00:00:00",
        "target": "2002-01-01 00:00:00",
    }
    _write(
        {
            "operation": "add_item_to_collection",
            "item_key": source,
            "collection_key": collection,
        }
    )

    common_text = (
        "merge native proof attachment identity annotations collections relations notes tags"
    )
    source_match = add_attachment(
        source,
        f"source matching {source_match_annotation}",
        "source-match.pdf",
        _pdf_bytes(common_text, annotation=source_match_annotation),
    )
    source_distinct = add_attachment(
        source,
        "source distinct annotated",
        "source-distinct.pdf",
        _pdf_bytes("distinct annotated native merge proof fixture", annotation="highlight"),
    )
    target_match = add_attachment(
        target,
        f"target matching {target_match_annotation}",
        "target-match.pdf",
        _pdf_bytes(common_text, annotation=target_match_annotation),
    )

    source_tag = f"native-{label}-source-only-{uid}"
    shared_tag = f"native-{label}-shared-tag-{uid}"
    _write(
        {"operation": "add_item_tags", "item_key": source, "tags": [source_tag, shared_tag]}
    )
    target_shared_type = _js(
        "const lib = Zotero.Libraries.userLibraryID;"
        f"const target = Zotero.Items.getByLibraryAndKey(lib, '{target}');"
        f"target.addTag('{shared_tag}', 1);"
        "await target.saveTx();"
        f"return target.getTagType('{shared_tag}');"
    )
    assert target_shared_type == 1, "target shared tag was not automatic before merge"

    setup_relations = _js(
        "const lib = Zotero.Libraries.userLibraryID;"
        "const get = key => Zotero.Items.getByLibraryAndKey(lib, key);"
        "const uri = item => Zotero.URI.getItemURI(item);"
        f"get('{source}').addRelation('dc:relation', uri(get('{third}')));"
        f"get('{source}').addRelation('dc:relation', uri(get('{shared}')));"
        f"get('{source}').addRelation('dc:relation', uri(get('{target}')));"
        f"get('{target}').addRelation('dc:relation', uri(get('{shared}')));"
        f"get('{third}').addRelation('dc:relation', uri(get('{source}')));"
        f"await Promise.all(['{source}', '{target}', '{third}'].map("
        "key => get(key).saveTx()));"
        "return {source: get('" + source + "').getRelations()};"
    )
    assert setup_relations["source"]["dc:relation"]

    source_note_text = (
        f'<p>source %2Fitems%2F{source} attachment data-attachment-key="{source_match}"</p>'
    )
    source_note = _write(
        {"operation": "attach_note", "parent_item_key": source, "note_text": source_note_text}
    )["note_key"]
    items.append(source_note)
    target_note_text = (
        f'<p>target attachment data-attachment-key="{target_match}"</p>'
    )
    target_note = _write(
        {"operation": "attach_note", "parent_item_key": target, "note_text": target_note_text}
    )["note_key"]
    items.append(target_note)

    fixture.update(
        {
            "collection": collection,
            "source": source,
            "target": target,
            "third": third,
            "shared": shared,
            "source_match": source_match,
            "source_distinct": source_distinct,
            "target_match": target_match,
            "source_tag": source_tag,
            "shared_tag": shared_tag,
            "source_note": source_note,
            "source_note_text": source_note_text,
            "target_note": target_note,
            "target_note_text": target_note_text,
        }
    )
    return fixture


def _cleanup(fixture: dict[str, Any]) -> None:
    for item_key in fixture["items"]:
        try:
            helpers.trash_item(item_key)
        except Exception as exc:  # pragma: no cover - cleanup must not mask a proof
            print(f"native merge cleanup failed for {item_key}: {exc}")
    for collection_key in fixture["collections"]:
        try:
            helpers.trash_collection(collection_key)
        except Exception as exc:  # pragma: no cover - cleanup must not mask a proof
            print(f"native merge collection cleanup failed for {collection_key}: {exc}")


def test_native_merge_public_endpoint_full_state() -> None:
    fixture = _fixture("full")
    try:
        source = fixture["source"]
        target = fixture["target"]
        collection = fixture["collection"]

        before_target = helpers.get_item(target)["data"]
        assert collection not in before_target["collections"]
        assert collection in helpers.get_item(source)["data"]["collections"]
        before_dates = _js(
            "const lib = Zotero.Libraries.userLibraryID;"
            "const get = key => Zotero.Items.getByLibraryAndKey(lib, key);"
            f"return {{source: get('{source}').dateAdded, target: get('{target}').dateAdded}};"
        )
        assert before_dates["source"] < before_dates["target"]

        payload = _write(
            {"operation": "merge_items", "source_key": source, "target_key": target}
        )
        assert payload["details"] == {
            "source_key": source,
            "target_key": target,
            "transferred": {
                "attachments": 2,
                "notes": 1,
                "tags": 1,
                "relations": 1,
            },
        }

        assert helpers.wait_for(lambda: helpers.is_deleted(source))
        assert not helpers.is_deleted(target)
        _reload_items(fixture["items"])

        target_data = helpers.get_item(target)["data"]
        assert target_data["key"] == target
        assert target_data["title"] == before_target["title"]
        assert target_data["date"] == before_target["date"]
        assert collection in target_data["collections"]

        source_uri = _item_uri(source)
        target_uri = _item_uri(target)
        third_uri = _item_uri(fixture["third"])
        shared_uri = _item_uri(fixture["shared"])
        target_match_uri = _item_uri(fixture["target_match"])

        relations = target_data["relations"]
        assert relations["dc:replaces"] == [source_uri]
        assert set(relations["dc:relation"]) == {third_uri, shared_uri}
        assert target_uri not in relations["dc:relation"]
        third_relations = helpers.get_item(fixture["third"])["data"]["relations"]
        assert set(third_relations["dc:relation"]) == {target_uri}

        assert {fixture["source_tag"], fixture["shared_tag"]} <= helpers.tag_names(
            helpers.get_item(target)
        )
        tag_types = _js(
            "const lib = Zotero.Libraries.userLibraryID;"
            f"const target = Zotero.Items.getByLibraryAndKey(lib, '{target}');"
            "return {"
            f"source_only: target.getTagType('{fixture['source_tag']}'), "
            f"shared: target.getTagType('{fixture['shared_tag']}')"
            "};"
        )
        assert tag_types == {"source_only": 0, "shared": 0}

        after_dates = _js(
            "const lib = Zotero.Libraries.userLibraryID;"
            "const get = key => Zotero.Items.getByLibraryAndKey(lib, key);"
            f"return {{source: get('{source}').dateAdded, target: get('{target}').dateAdded}};"
        )
        assert after_dates["target"] == before_dates["source"]

        children = {
            child["key"]: child for child in helpers.get_children(target)
        }
        assert set(children) == {
            fixture["source_match"],
            fixture["source_distinct"],
            fixture["source_note"],
            fixture["target_note"],
        }
        assert all(child["data"]["parentItem"] == target for child in children.values())

        source_note = children[fixture["source_note"]]["data"]["note"]
        assert f"%2Fitems%2F{target}" in source_note
        assert f"%2Fitems%2F{source}" not in source_note
        assert f'data-attachment-key="{fixture["source_match"]}"' in source_note
        assert children[fixture["target_note"]]["data"]["note"] == fixture["target_note_text"]

        attachment_facts = _js(
            "const lib = Zotero.Libraries.userLibraryID;"
            "const get = key => Zotero.Items.getByLibraryAndKey(lib, key);"
            "const rp = Zotero.Relations.replacedItemPredicate;"
            "const fact = async key => {"
            "  const item = get(key);"
            "  const relations = item.getRelations();"
            "  return {"
            "    deleted: item.deleted,"
            "    parent: item.parentKey,"
            "    annotated: await item.hasEmbeddedAnnotations(),"
            "    replaces: relations[rp] || []"
            "  };"
            "};"
            "return {"
            f"source_match: await fact('{fixture['source_match']}'), "
            f"source_distinct: await fact('{fixture['source_distinct']}'), "
            f"target_match: await fact('{fixture['target_match']}')"
            "};"
        )
        assert attachment_facts == {
            "source_match": {
                "deleted": False,
                "parent": target,
                "annotated": True,
                "replaces": [target_match_uri],
            },
            "source_distinct": {
                "deleted": False,
                "parent": target,
                "annotated": True,
                "replaces": [],
            },
            "target_match": {
                "deleted": True,
                "parent": target,
                "annotated": False,
                "replaces": [],
            },
        }
    finally:
        _cleanup(fixture)


def test_native_merge_reverse_attachment_survivor() -> None:
    """With no source annotations, Zotero keeps the target attachment instead.

    The audit's reverse-survivor witness has the same one live attachment before
    and after, so target cardinality alone cannot distinguish the outcomes. The
    counters are source-derived: the consolidated source attachment is accounted
    for even though it is the one that gets trashed.
    """
    fixture = _fixture(
        "reverse",
        source_match_annotation="plain",
        target_match_annotation="plain",
    )
    try:
        source = fixture["source"]
        target = fixture["target"]

        payload = _write(
            {"operation": "merge_items", "source_key": source, "target_key": target}
        )
        assert payload["details"] == {
            "source_key": source,
            "target_key": target,
            "transferred": {
                "attachments": 2,
                "notes": 1,
                "tags": 1,
                "relations": 1,
            },
        }

        assert helpers.wait_for(lambda: helpers.is_deleted(source))
        _reload_items(fixture["items"])

        children = {child["key"]: child for child in helpers.get_children(target)}
        assert set(children) == {
            fixture["source_distinct"],
            fixture["source_note"],
            fixture["target_note"],
            fixture["target_match"],
        }
        assert all(child["data"]["parentItem"] == target for child in children.values())

        source_note = children[fixture["source_note"]]["data"]["note"]
        assert f'data-attachment-key="{fixture["target_match"]}"' in source_note
        assert f'data-attachment-key="{fixture["source_match"]}"' not in source_note

        source_match_uri = _item_uri(fixture["source_match"])
        attachment_facts = _js(
            "const lib = Zotero.Libraries.userLibraryID;"
            "const get = key => Zotero.Items.getByLibraryAndKey(lib, key);"
            "const rp = Zotero.Relations.replacedItemPredicate;"
            "const fact = async key => {"
            "  const item = get(key);"
            "  return {"
            "    deleted: item.deleted,"
            "    parent: item.parentKey,"
            "    annotated: await item.hasEmbeddedAnnotations(),"
            "    replaces: item.getRelations()[rp] || []"
            "  };"
            "};"
            "return {"
            f"source_match: await fact('{fixture['source_match']}'), "
            f"target_match: await fact('{fixture['target_match']}'), "
            f"source_distinct: await fact('{fixture['source_distinct']}')"
            "};"
        )
        assert attachment_facts == {
            "source_match": {
                # Zotero trashes the consolidated source attachment without
                # reparenting it; its live replacement is the target attachment.
                "deleted": True,
                "parent": source,
                "annotated": False,
                "replaces": [],
            },
            "target_match": {
                "deleted": False,
                "parent": target,
                "annotated": False,
                "replaces": [source_match_uri],
            },
            "source_distinct": {
                "deleted": False,
                "parent": target,
                "annotated": True,
                "replaces": [],
            },
        }
    finally:
        _cleanup(fixture)


def _snapshot(keys: list[str]) -> dict[str, Any]:
    return {
        "items": {
            key: {
                field: helpers.get_item(key)["data"].get(field) for field in _MERGE_FIELDS
            }
            for key in keys
        },
        "children": {key: _child_keys(key) for key in keys},
    }


def test_native_merge_transaction_failure_rolls_back() -> None:
    fixture = _fixture("failure")
    keys = list(fixture["items"])
    try:
        before = _snapshot(keys)

        installed = _js(
            "if (Zotero.DB.__nativeMergeProofOriginal73) {"
            "  throw new Error('transaction failure patch already installed');"
            "}"
            "Zotero.DB.__nativeMergeProofOriginal73 = Zotero.DB.executeTransaction;"
            "const original = Zotero.DB.__nativeMergeProofOriginal73;"
            "Zotero.DB.executeTransaction = function (fn, ...args) {"
            "  Zotero.DB.executeTransaction = original;"
            "  delete Zotero.DB.__nativeMergeProofOriginal73;"
            "  return original.call(this, async (...innerArgs) => {"
            "    await fn(...innerArgs);"
            "    throw new Error('forced native merge transaction failure 73');"
            "  }, ...args);"
            "};"
            "return 'installed';"
        )
        assert installed == "installed"

        body = {
            "operation": "merge_items",
            "source_key": fixture["source"],
            "target_key": fixture["target"],
        }
        error = _write_expecting_error(body, 500)
        assert error["success"] is False
        assert error["operation"] == "merge_items"
        assert error["stage"] == "write_endpoint"
        assert error["error"] == "forced native merge transaction failure 73"

        # The injected throw happens inside Zotero's transaction, after the
        # native merge has staged every mutation, so rollback is the only way
        # the pre-merge database state can survive.
        _reload_items(keys)
        after = _snapshot(keys)
        assert after == before, "rolled-back merge changed library state"
        assert helpers.get_item(fixture["target"])["data"]["title"] == before["items"][
            fixture["target"]
        ]["title"]
        assert not helpers.is_deleted(fixture["source"])
        assert not helpers.is_deleted(fixture["target"])
    finally:
        _js(
            "if (Zotero.DB.__nativeMergeProofOriginal73) {"
            "  Zotero.DB.executeTransaction = Zotero.DB.__nativeMergeProofOriginal73;"
            "  delete Zotero.DB.__nativeMergeProofOriginal73;"
            "}"
            "return 'restored';"
        )
        _reload_items(keys)
        _cleanup(fixture)
