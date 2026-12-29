import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";
import type { ESTree, SourceCode } from "@oxlint/plugins";
import { resolveVariable } from "./vendor/anti-slop/src/shared/variable.ts";

const RUNNER_EXPORTS = new Set(["test", "describe", "it", "suite"]);

type BindingKind = "direct" | "namespace" | "both" | "context" | "none";

function isTrueLiteral(node: ESTree.Node | null | undefined): boolean {
    return node?.type === "Literal" && node.value === true;
}

function isOnlyTrueProperty(prop: ESTree.ObjectProperty | ESTree.SpreadElement): boolean {
    if (prop.type !== "Property" || prop.computed) return false;
    const key = prop.key.type === "Identifier"
        ? prop.key.name
        : prop.key.type === "Literal"
        ? String(prop.key.value)
        : null;
    return key === "only" && isTrueLiteral(prop.value);
}

function hasOnlyOption(args: ESTree.CallExpression["arguments"]): boolean {
    return args.some((arg) => arg.type === "ObjectExpression" && arg.properties.some(isOnlyTrueProperty));
}

function memberChain(node: ESTree.Expression): { root: ESTree.IdentifierReference; props: string[] } | null {
    if (node.type === "Identifier") return { root: node, props: [] };
    if (node.type !== "MemberExpression" || node.computed || node.property.type !== "Identifier") return null;
    const base = memberChain(node.object);
    return base ? { root: base.root, props: [...base.props, node.property.name] } : null;
}

function isNodeTestRequire(source: SourceCode, init: ESTree.Expression | null | undefined): boolean {
    if (!init || init.type !== "CallExpression") return false;
    if (init.callee.type !== "Identifier" || init.callee.name !== "require") return false;
    if (resolveVariable(source, init.callee)?.defs.length) return false;
    const first = init.arguments.at(0);
    return first?.type === "Literal" && first.value === "node:test";
}

function runnerExport(name: string): BindingKind {
    if (name === "default" || name === "test") return "both";
    return RUNNER_EXPORTS.has(name) ? "direct" : "none";
}

function importBindingKind(spec: ESTree.Node): BindingKind {
    if (spec.type === "ImportNamespaceSpecifier") return "namespace";
    if (spec.type === "ImportDefaultSpecifier") return "both";
    if (spec.type === "ImportSpecifier") {
        const imported = spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value;
        return runnerExport(imported);
    }
    return "none";
}

function requireBindingKind(source: SourceCode, declarator: ESTree.VariableDeclarator, nameNode: ESTree.Node): BindingKind {
    if (!isNodeTestRequire(source, declarator.init)) return "none";
    if (declarator.id.type === "Identifier") return "both";
    if (declarator.id.type !== "ObjectPattern") return "none";
    for (const prop of declarator.id.properties) {
        if (prop.type !== "Property" || prop.computed || prop.value !== nameNode) continue;
        if (prop.key.type === "Identifier") return runnerExport(prop.key.name);
    }
    return "none";
}

function isCallbackContextParam(
    sourceCode: SourceCode,
    fn: ESTree.Node,
    nameNode: ESTree.Node,
): boolean {
    if (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression") return false;
    if (fn.params.at(0) !== nameNode) return false;
    const parent = fn.parent;
    if (parent.type !== "CallExpression" || !parent.arguments.includes(fn)) return false;
    return runnerCallKind(sourceCode, parent.callee) !== "none";
}

function bindingKindOf(sourceCode: SourceCode, identifier: ESTree.IdentifierReference): BindingKind {
    const variable = resolveVariable(sourceCode, identifier);
    if (!variable) return "none";
    for (const def of variable.defs) {
        if (def.type === "ImportBinding" && def.parent?.type === "ImportDeclaration" && def.parent.source.value === "node:test") {
            const kind = importBindingKind(def.node);
            if (kind !== "none") return kind;
        } else if (def.type === "Variable" && def.node.type === "VariableDeclarator") {
            const kind = requireBindingKind(sourceCode, def.node, def.name);
            if (kind !== "none") return kind;
        } else if (def.type === "Parameter" && isCallbackContextParam(sourceCode, def.node, def.name)) {
            return "context";
        }
    }
    return "none";
}

function memberCallKind(kind: BindingKind, props: string[]): "focused" | "runner" | "none" {
    const canCall = kind === "direct" || kind === "both";
    const isNs = kind === "namespace" || kind === "both";
    if (props.length === 0) return canCall ? "runner" : "none";
    if (props.length === 2) {
        return isNs && RUNNER_EXPORTS.has(props[0]) && props[1] === "only" ? "focused" : "none";
    }
    if (props.length !== 1) return "none";
    if ((canCall || isNs) && props[0] === "only") return "focused";
    if (isNs && RUNNER_EXPORTS.has(props[0])) return "runner";
    return kind === "context" && props[0] === "test" ? "runner" : "none";
}

function runnerCallKind(sourceCode: SourceCode, callee: ESTree.Expression): "focused" | "runner" | "none" {
    const chain = memberChain(callee);
    if (!chain) return "none";
    const kind = bindingKindOf(sourceCode, chain.root);
    return kind === "none" ? "none" : memberCallKind(kind, chain.props);
}

const noFocusedNodeTestRule = defineRule({
    meta: {
        type: "problem",
        docs: {
            description: "Disallow focused node:test calls (.only or { only: true }).",
        },
        messages: {
            focusedTest: "Remove focused test execution before staging so the full suite runs.",
        },
    },
    createOnce(context) {
        return {
            CallExpression(node) {
                if (node.callee.type === "Super" || node.callee.type === "V8IntrinsicExpression") return;
                const kind = runnerCallKind(context.sourceCode, node.callee);
                if (kind === "focused" || (kind === "runner" && hasOnlyOption(node.arguments))) {
                    context.report({ node, messageId: "focusedTest" });
                }
            },
        };
    },
});

const stageGuardPlugin = eslintCompatPlugin({
    meta: { name: "stage-guard" },
    rules: {
        "no-focused-node-test": noFocusedNodeTestRule,
    },
});

export default stageGuardPlugin;
