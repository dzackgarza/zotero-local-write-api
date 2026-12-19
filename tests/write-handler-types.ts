// Compile-time assertions for the generated handler-table contract. Included by
// tsconfig and checked by `bun run typecheck`; deliberately not a runtime test.
// Each @ts-expect-error must correspond to a real type error, so weakening the
// generated operation union, request types or success variants fails typecheck.
import type { components } from "../src/generated/openapi";
import type { WriteHandlerTable } from "../src/request-validation";
import { successResult } from "../src/responses";

type SyncRequest = components["schemas"]["SyncRequest"];
type DeleteTagRequest = components["schemas"]["DeleteTagRequest"];

function typeAssertions() {
  const syncHandler = async (_data: SyncRequest) =>
    successResult("sync", { triggered: true, completed: true });

  // @ts-expect-error the table must contain every generated operation
  const incomplete = { sync: syncHandler } satisfies WriteHandlerTable;
  void incomplete;

  // @ts-expect-error an unknown operation is not part of the generated table
  const unknownOperation = { not_an_operation: syncHandler } satisfies WriteHandlerTable;
  void unknownOperation;

  const wrongRequest = async (_data: DeleteTagRequest) =>
    successResult("delete_tag", { tag_name: "x", modified_item_count: 1 });
  // @ts-expect-error a handler must accept its own generated request shape
  const wrongRequestTable = { sync: wrongRequest } satisfies Partial<WriteHandlerTable>;
  void wrongRequestTable;

  const wrongSuccess = async (_data: SyncRequest) =>
    successResult("delete_tag", { tag_name: "x", modified_item_count: 1 });
  // @ts-expect-error the success operation must match the handler's operation
  const wrongSuccessTable = { sync: wrongSuccess } satisfies Partial<WriteHandlerTable>;
  void wrongSuccessTable;

  // @ts-expect-error success details must match the generated success variant
  const wrongDetails = successResult("sync", { triggered: "yes", completed: true });
  void wrongDetails;
}

void typeAssertions;
