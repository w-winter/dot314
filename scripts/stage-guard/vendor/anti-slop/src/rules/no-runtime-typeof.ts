import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

type RuntimeFunction = ESTree.ArrowFunctionExpression | ESTree.Function;

function isRuntimeFunction(node: ESTree.Node): node is RuntimeFunction {
	return (
		node.type === "ArrowFunctionExpression" ||
		node.type === "FunctionDeclaration" ||
		node.type === "FunctionExpression"
	);
}

const BOUNDARY_PARSER_NAME = /^(?:parse|decode|deserialize|validate)(?:[A-Z0-9_]|$)/u;

function enclosingFunctionName(node: RuntimeFunction): string | null {
	if (node.type !== "ArrowFunctionExpression" && node.id?.type === "Identifier") return node.id.name;
	const parent = node.parent;
	if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier") return parent.id.name;
	if (
		(parent.type === "MethodDefinition" || parent.type === "Property") &&
		!parent.computed &&
		parent.key.type === "Identifier"
	) {
		return parent.key.name;
	}
	return null;
}

function isAllowedFunction(fn: RuntimeFunction, allowInTypeGuards: boolean, allowInParsers: boolean): boolean {
	if (allowInTypeGuards && fn.returnType?.typeAnnotation.type === "TSTypePredicate") {
		return true;
	}
	if (!allowInParsers) return false;
	const name = enclosingFunctionName(fn);
	return name !== null && BOUNDARY_PARSER_NAME.test(name);
}

function isAllowedScope(node: ESTree.Node, allowInTypeGuards: boolean, allowInParsers: boolean): boolean {
	let current: ESTree.Node | null = node.parent;
	while (current !== null && current.type !== "Program") {
		if (isRuntimeFunction(current)) {
			return isAllowedFunction(current, allowInTypeGuards, allowInParsers);
		}
		current = current.parent;
	}
	return false;
}

/** Disallow runtime typeof checks that narrow unparsed values instead of decoding them. */
export const noRuntimeTypeofRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow runtime typeof checks; external values must be decoded into meaningful types at their I/O boundary.",
		},
		messages: {
			runtimeTypeof:
				"A `typeof` check narrows a representation without establishing its contract. Parse input at its I/O boundary, then branch on the domain value.",
		},
		schema: [
			{
				type: "object",
				properties: {
					allowInTypeGuards: { type: "boolean" },
					allowInParsers: { type: "boolean" },
				},
				additionalProperties: false,
			},
		],
		defaultOptions: [{ allowInTypeGuards: false, allowInParsers: false }],
	},
	createOnce(context) {
		return {
			UnaryExpression(node) {
				const option = context.options[0];
				const allowInTypeGuards =
					option instanceof Object &&
					!Array.isArray(option) &&
					option.allowInTypeGuards === true;
				const allowInParsers =
					option instanceof Object &&
					!Array.isArray(option) &&
					option.allowInParsers === true;
				if (
					node.operator === "typeof" &&
					!isAllowedScope(node, allowInTypeGuards, allowInParsers)
				) {
					context.report({ node, messageId: "runtimeTypeof" });
				}
			},
		};
	},
});
