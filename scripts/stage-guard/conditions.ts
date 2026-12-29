import { extname, join, relative } from "node:path";
import { ESLint, type Linter, type Rule } from "eslint";
import ts from "typescript";
import { parser, plugin } from "typescript-eslint";
import { z } from "zod";
import { type Diagnostic, type Input, readConfig } from "./analyzer.ts";
import type { Repository } from "./git.ts";
import { included } from "./paths.ts";
import { type LintProject, lintProjects } from "./projects.ts";
import { typescript } from "./scope.ts";

const BOUNDARY_PARSER_NAME = /^(?:parse|decode|deserialize|validate)(?:[A-Z0-9_]|$)/u;
const CONDITION_RULES: Linter.RulesRecord = {
    "@typescript-eslint/no-unnecessary-condition": "error",
    "@typescript-eslint/no-floating-promises": "error",
    "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
    "@typescript-eslint/no-unnecessary-type-assertion": "error",
    "@typescript-eslint/switch-exhaustiveness-check": "error",
};
const TYPEOF_RULE_ID = "stage-guard/no-runtime-typeof";
const TYPEOF_RULES: Linter.RulesRecord = { [TYPEOF_RULE_ID]: "error" };
const ALL_TYPED_RULES: Linter.RulesRecord = { ...CONDITION_RULES, ...TYPEOF_RULES };
const config = z.object({
    include: z.array(z.string()).default(["**/*.ts", "**/*.tsx"]),
    exclude: z.array(z.string()).default([
        "node_modules",
        ".venv",
        "dist",
        "build",
        "coverage",
        "__generated__",
        "generated",
        "vendor",
    ].map((dir) => "**/" + dir + "/**")),
});

// Analyze resolution failures only; the staging guard isn't a project-wide type check.
const unresolved = new Set([
    2307,
    2792, // module not found
    2688, // missing type definitions
    6305, // referenced declaration output missing
    7016, // no declaration file
]);

function moduleOf(node: ts.Node) {
    const statement = ts.findAncestor(node, (n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n));
    return statement?.moduleSpecifier;
}

function dependencyErrors(project: LintProject) {
    const diagnostics = new Map<ts.SourceFile, readonly ts.Diagnostic[]>();
    return (node: ts.Node) => {
        const file = node.getSourceFile();
        let errors = diagnostics.get(file);
        if (!errors) {
            const owner = project.sourceProgram(file.fileName);
            const source = owner.getSourceFile(file.fileName);
            if (!source) throw new Error("Missing TypeScript input: " + file.fileName);
            errors = owner.getSemanticDiagnostics(source);
            diagnostics.set(file, errors);
        }
        // TypeScript points at the named specifier for a missing export and the module string for a missing file.
        const specifier = moduleOf(node);
        const contains = (part: ts.Node, pos: number) => part.pos <= pos && pos < part.end;
        return errors.filter(({ start }) =>
            start === undefined || contains(node, start) || (specifier && contains(specifier, start))
        );
    };
}

function dependencies({ files, program }: LintProject, dir: string) {
    const broken = new Map<ts.Declaration, string>();
    const checker = program.getTypeChecker();
    const pending = new Set<ts.Node>();
    for (const path of files) {
        const file = program.getSourceFile(join(dir, path));
        if (!file) throw new Error("Missing TypeScript input: " + path);
        pending.add(file);
    }

    // Follow each imported symbol so a broken sibling export cannot block its consumer.
    const visited = new Set<ts.Symbol>();
    function follow(symbol: ts.Symbol) {
        if (visited.has(symbol)) return;
        visited.add(symbol);
        for (const declaration of symbol.declarations ?? []) {
            const file = declaration.getSourceFile();
            if (ts.isSourceFile(declaration) || pending.has(file)) continue;
            if (!file.fileName.startsWith(dir + "/") || file.fileName.includes("/node_modules/")) continue;
            pending.add(declaration);
        }
        if (!(symbol.flags & ts.SymbolFlags.Alias)) return;
        const target = checker.getImmediateAliasedSymbol(symbol);
        if (target) follow(target);
        else if (checker.isUnknownSymbol(checker.getAliasedSymbol(symbol))) {
            for (const declaration of symbol.declarations ?? []) broken.set(declaration, symbol.name);
        }
    }

    function visit(node: ts.Node) {
        if (ts.isIdentifier(node)) {
            const symbol = checker.getSymbolAtLocation(node);
            if (symbol) follow(symbol);
        }
        ts.forEachChild(node, visit);
    }

    for (const node of pending) visit(node);
    return { pending, broken };
}

function missingTypes(project: LintProject, dir: string) {
    const { pending, broken } = dependencies(project, dir);
    const errorsFor = dependencyErrors(project);
    const issues = new Set(project.configured.getOptionsDiagnostics().filter((d) => d.category === ts.DiagnosticCategory.Error));
    for (const node of pending) {
        for (const error of errorsFor(node)) {
            if (unresolved.has(error.code)) issues.add(error);
        }
    }
    const missing: Diagnostic[] = [];
    for (const [declaration, name] of broken) {
        const errors = errorsFor(declaration);
        for (const error of errors) issues.add(error);
        if (errors.length) continue;
        // skipLibCheck can suppress diagnostics even when an imported declaration has no target.
        const file = declaration.getSourceFile();
        const module = moduleOf(declaration);
        missing.push({
            path: relative(dir, file.fileName),
            line: file.getLineAndCharacterOfPosition(declaration.getStart()).line + 1,
            rule: "typescript",
            severity: "incomplete",
            message: "Cannot resolve " + name + (module ? " from " + module.getText(file) : ""),
        });
    }
    return missing.concat([...issues].map((issue) => ({
        path: issue.file ? relative(dir, issue.file.fileName) : "tsconfig",
        line: issue.file && issue.start !== undefined
            ? issue.file.getLineAndCharacterOfPosition(issue.start).line + 1
            : 0,
        rule: "TS" + issue.code,
        severity: "incomplete",
        message: ts.flattenDiagnosticMessageText(issue.messageText, "\n"),
    })));
}

function expressionAt<T extends ts.Expression>(source: ts.SourceFile, start: number, matches: (node: ts.Node) => node is T) {
    function visit(node: ts.Node): T | undefined {
        if (start < node.pos || start >= node.end) return;
        if (matches(node) && node.getStart(source) === start) return node;
        return ts.forEachChild(node, visit);
    }
    return visit(source);
}

const registrationNames = new Set(["test", "describe", "it", "suite", "skip", "todo", "only"]);

// TestContext.test has the same callable type as the registration function, but its promise must be awaited.
function isTestRegistration(program: ts.Program, file: string, item: Linter.LintMessage) {
    if (item.ruleId !== "@typescript-eslint/no-floating-promises") return false;
    const source = program.getSourceFile(file);
    if (!source) throw new Error("Missing TypeScript input: " + file);
    const start = source.getPositionOfLineAndCharacter(item.line - 1, item.column - 1);
    const call = expressionAt(source, start, ts.isCallExpression);
    if (!call) return false;
    const checker = program.getTypeChecker();
    const symbol = checker.getSymbolAtLocation(call.expression);
    if (!symbol) return false;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = target.valueDeclaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || !registrationNames.has(target.name)) return false;
    return Boolean(ts.findAncestor(declaration, (node) =>
        ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && node.name.text === "node:test"
    ));
}

function isOpaqueTypeNode(type: ts.TypeNode): boolean {
    if (ts.isParenthesizedTypeNode(type)) return isOpaqueTypeNode(type.type);
    if (
        type.kind === ts.SyntaxKind.UnknownKeyword ||
        type.kind === ts.SyntaxKind.AnyKeyword ||
        type.kind === ts.SyntaxKind.VoidKeyword
    ) return true;
    if (ts.isUnionTypeNode(type)) return type.types.some(isOpaqueTypeNode);
    if (
        ts.isTypeReferenceNode(type) &&
        ts.isIdentifier(type.typeName) &&
        (type.typeName.text === "Promise" || type.typeName.text === "PromiseLike")
    ) {
        const inner = type.typeArguments?.[0];
        return inner !== undefined && isOpaqueTypeNode(inner);
    }
    return false;
}

function functionNameOf(fn: ts.SignatureDeclaration): string | null {
    if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
    const parent = fn.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    return null;
}

function isAllowedTypeofScope(node: ts.Node): boolean {
    let current = node.parent;
    while (!ts.isSourceFile(current)) {
        if (ts.isFunctionLike(current)) {
            if (!current.type) return false;
            if (ts.isTypePredicateNode(current.type)) return true;
            const name = functionNameOf(current);
            return name !== null && BOUNDARY_PARSER_NAME.test(name) && !isOpaqueTypeNode(current.type);
        }
        current = current.parent;
    }
    return false;
}

function hasUnparsedType(type: ts.Type): boolean {
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
    return type.isUnion() && type.types.some(hasUnparsedType);
}

function typedTypeofRule(program: ts.Program): Rule.RuleModule {
    const checker = program.getTypeChecker();
    return {
        meta: {
            type: "problem",
            docs: {
                description: "Disallow runtime typeof checks on unknown or any values outside type guards and boundary parsers.",
            },
        },
        create(context) {
            return {
                UnaryExpression(node) {
                    if (node.operator !== "typeof" || !node.range) return;
                    const source = program.getSourceFile(context.filename);
                    if (!source) return;
                    const tsNode = expressionAt(source, node.range[0], ts.isTypeOfExpression);
                    if (!tsNode || isAllowedTypeofScope(tsNode)) return;
                    const operandType = checker.getTypeAtLocation(tsNode.expression);
                    if (!hasUnparsedType(operandType)) return;
                    context.report({
                        node,
                        message: "Avoid runtime `typeof` on an unparsed `unknown` or `any` value. Decode input in a type guard or boundary parser, then narrow a declared union.",
                    });
                },
            };
        },
    };
}

async function runEslintRules(dir: string, program: ts.Program, paths: string[], rules: Linter.RulesRecord) {
    if (!paths.length) return [];
    const stageGuard = { rules: { "no-runtime-typeof": typedTypeofRule(program) } };
    const eslint = new ESLint({
        cwd: dir,
        overrideConfigFile: true,
        globInputPaths: false,
        overrideConfig: [{
            files: ["**/*.ts", "**/*.tsx"],
            languageOptions: { parser, parserOptions: { tsconfigRootDir: dir, programs: [program] } },
            linterOptions: { reportUnusedDisableDirectives: "off" },
            plugins: { "@typescript-eslint": plugin, "stage-guard": stageGuard },
            rules,
        }],
    });
    const results = await eslint.lintFiles(paths.map((path) => join(dir, path)));
    if (results.length !== paths.length) throw new Error("ESLint did not check every requested file.");
    return results.flatMap((result) => {
        const path = relative(dir, result.filePath);
        const diagnostics: Diagnostic[] = [];
        for (const item of result.messages) {
            if (item.fatal || !item.ruleId || (!item.line && item.messageId !== "noStrictNullCheck")) {
                throw new Error(path + ": " + item.message);
            }
            if (
                !Object.hasOwn(rules, item.ruleId) && !item.messageId &&
                item.message === "Definition for rule '" + item.ruleId + "' was not found."
            ) continue;
            if (isTestRegistration(program, result.filePath, item)) continue;
            diagnostics.push({
                path,
                rule: item.ruleId,
                line: item.line,
                column: item.column,
                severity: "error",
                message: item.message,
            });
        }
        return diagnostics;
    });
}

export async function conditions(input: Input, repo: Repository, configFile?: string) {
    const policy = configFile ? readConfig(configFile, config) : config.parse({});
    const covers = (path: string) => typescript.has(extname(path)) && included(path, policy);
    const files = input.paths.filter(covers);
    const diagnostics: Diagnostic[] = [];
    for (const group of lintProjects(repo, input.dir, files)) {
        diagnostics.push(...missingTypes(group, input.dir));
        diagnostics.push(...await runEslintRules(input.dir, group.program, group.files, CONDITION_RULES));
    }
    return { diagnostics, covers };
}

export async function typedLint(dir: string, projects: LintProject[], suite: "lint" | "scan") {
    const policy = config.parse({});
    const coversConditions = (path: string) => suite === "lint" && typescript.has(extname(path)) && included(path, policy);
    const diagnostics: Diagnostic[] = [];
    for (const group of projects) {
        diagnostics.push(...missingTypes(group, dir));
        const inPolicy = group.files.filter(coversConditions);
        const outOfPolicy = group.files.filter((path) => !coversConditions(path));
        diagnostics.push(...await runEslintRules(dir, group.program, inPolicy, ALL_TYPED_RULES));
        diagnostics.push(...await runEslintRules(dir, group.program, outOfPolicy, TYPEOF_RULES));
    }
    const covers = (from: string, _to: string, rule: string) =>
        rule === TYPEOF_RULE_ID ? typescript.has(extname(from)) : coversConditions(from);
    return { diagnostics, covers };
}
