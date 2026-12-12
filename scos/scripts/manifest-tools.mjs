// Turns Superset's MCP `tools/list` (JSON on stdin) into the `tools` of heizen-app.json:
//   node scripts/manifest-tools.mjs < tools.json > tools.generated.json
// Every tool takes Superset's `request` as one object whose fields the description spells out,
// because the platform's tool schema has no unions or references.
import { readFileSync } from "node:fs";

const TOOLS = JSON.parse(
	readFileSync(new URL("../src/tools.ts", import.meta.url), "utf8").replace(
		/^[\s\S]*?TOOLS[^=]*=\s*(\{[\s\S]*?\n\});[\s\S]*$/,
		(_, body) =>
			body
				.replace(/(\w+):\s*\{ writes: (true|false) \}/g, '"$1": { "writes": $2 }')
				.replace(/,(\s*\})/g, "$1"),
	),
);

const listed = JSON.parse(readFileSync(0, "utf8"));
const byName = Object.fromEntries(listed.map((t) => [t.name, t]));

const typeOf = (schema) => {
	if (schema.type) return schema.type === "array" ? `${typeOf(schema.items ?? {})}[]` : schema.type;
	const options = (schema.anyOf ?? schema.oneOf ?? []).map(typeOf).filter((t) => t !== "null");
	return options.length ? [...new Set(options)].join("|") : "any";
};

const fieldLine = (name, schema, required) => {
	const note = (schema.description ?? "").replace(/\s+/g, " ").trim();
	const choices = schema.enum ? ` one of ${schema.enum.join(", ")}.` : "";
	return `${name} (${typeOf(schema)}${required ? ", required" : ""})${note ? `: ${note}` : ""}${choices}`;
};

const describeTool = (tool) => {
	const first = tool.description.split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim();
	return first.length > 500 ? `${first.slice(0, 497)}...` : first;
};

const LOCAL = {
	read_guide: {
		description:
			"How to use Superset from an agent: tables, chart and dashboard workflow, and what each tool takes. Read it before the first Superset tool call.",
		input: { type: "object", properties: {}, required: [] },
	},
};

const output = Object.entries(TOOLS).map(([name, { writes }]) => {
	if (LOCAL[name]) return { name, ...LOCAL[name], writes };
	const tool = byName[name];
	if (!tool) throw new Error(`Superset lists no tool ${name}.`);
	const schema = tool.inputSchema;
	const wrapped = schema.properties.request;
	const fields = wrapped
		? Object.entries(wrapped.properties ?? {})
				.filter(([field]) => !["use_cache", "force_refresh", "refresh_metadata", "cache_timeout", "cache_form_data"].includes(field))
				.map(([field, property]) => fieldLine(field, property, (wrapped.required ?? []).includes(field)))
		: [];
	const input = wrapped
		? {
				type: "object",
				properties: {
					request: {
						type: "object",
						description: fields.length ? `Fields: ${fields.join("; ")}` : "No fields; pass {}.",
					},
				},
				required: ["request"],
			}
		: {
				type: "object",
				properties: Object.fromEntries(
					Object.entries(schema.properties ?? {}).map(([field, property]) => [
						field,
						{ type: typeOf(property).split("|")[0], description: property.description ?? "" },
					]),
				),
				required: schema.required ?? [],
			};
	return { name, description: describeTool(tool), writes, input };
});

process.stdout.write(`${JSON.stringify(output, null, "\t")}\n`);
