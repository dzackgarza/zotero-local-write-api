#!/usr/bin/env bash

target=src/generated/openapi.ts
configs="${AI_REVIEW_CI_CONFIGS:-$HOME/ai-review-ci/tool-configs}"
generated="$(bun x --package @biomejs/biome@2.6.4 biome check --write --unsafe \
	--config-path "$configs/biome.json" --stdin-file-path="src/openapi-types.ts")"
if [[ -z "$generated" ]]; then
	echo "openapi-typescript wrote nothing to stdin" >&2
	exit 1
fi

case "${1:-}" in
write)
	printf '%s\n' "$generated" >"$target"
	;;
check)
	if ! diff -u "$target" <(printf '%s\n' "$generated"); then
		echo "$target differs from the formatted generator output; run 'bun run openapi:generate'" >&2
		exit 1
	fi
	;;
*)
	echo "usage: openapi-typescript openapi.yaml --default-non-nullable=false | $0 write|check" >&2
	exit 2
	;;
esac
