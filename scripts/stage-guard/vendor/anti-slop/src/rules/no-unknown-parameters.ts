import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

type Parameter = ESTree.ParamPattern;
type ParameterOwner =
  | ESTree.ArrowFunctionExpression
  | ESTree.Function
  | ESTree.TSCallSignatureDeclaration
  | ESTree.TSConstructSignatureDeclaration
  | ESTree.TSConstructorType
  | ESTree.TSFunctionType
  | ESTree.TSMethodSignature;

function parameterAnnotation(parameter: Parameter): ESTree.TSTypeAnnotation | null | undefined {
  if (parameter.type === "TSParameterProperty") {
    return parameterAnnotation(parameter.parameter);
  }
  if (parameter.type === "RestElement") {
    return parameter.typeAnnotation ?? parameterAnnotation(parameter.argument);
  }
  if (parameter.type === "AssignmentPattern") {
    return parameter.typeAnnotation ?? parameter.left.typeAnnotation;
  }
  return parameter.typeAnnotation;
}

function parameterName(parameter: Parameter, sourceText: string): string {
  if (parameter.type === "TSParameterProperty") {
    return parameterName(parameter.parameter, sourceText);
  }
  if (parameter.type === "AssignmentPattern") {
    return parameterName(parameter.left, sourceText);
  }
  if (parameter.type === "RestElement") {
    return parameterName(parameter.argument, sourceText);
  }
  return parameter.type === "Identifier"
    ? parameter.name
    : sourceText.replace(/\s*:\s*unknown\s*$/u, "");
}

const BOUNDARY_PARSER_NAME = /^(?:parse|decode|deserialize|validate)(?:[A-Z0-9_]|$)/u;

function functionName(node: ParameterOwner): string | null {
  if ("id" in node && node.id?.type === "Identifier") return node.id.name;
  const parent = node.parent;
  if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier") return parent.id.name;
  if (
    (parent.type === "MethodDefinition" || parent.type === "Property") &&
    !parent.computed &&
    parent.key.type === "Identifier"
  ) {
    return parent.key.name;
  }
  if (node.type === "TSMethodSignature" && !node.computed && node.key.type === "Identifier") {
    return node.key.name;
  }
  return null;
}

function isOpaqueReturn(type: ESTree.TSType): boolean {
  if (type.type === "TSParenthesizedType") return isOpaqueReturn(type.typeAnnotation);
  if (type.type === "TSUnknownKeyword" || type.type === "TSAnyKeyword" || type.type === "TSVoidKeyword") {
    return true;
  }
  if (type.type === "TSUnionType") return type.types.some(isOpaqueReturn);
  if (
    type.type === "TSTypeReference" &&
    type.typeName.type === "Identifier" &&
    (type.typeName.name === "Promise" || type.typeName.name === "PromiseLike")
  ) {
    const inner = type.typeArguments?.params[0];
    return inner !== undefined && isOpaqueReturn(inner);
  }
  return false;
}

function isBoundaryDecoder(node: ParameterOwner): boolean {
  const returnType = node.returnType?.typeAnnotation;
  if (!returnType) return false;
  if (returnType.type === "TSTypePredicate") return true;
  const name = functionName(node);
  return name !== null && BOUNDARY_PARSER_NAME.test(name) && !isOpaqueReturn(returnType);
}

/** Disallow unknown inputs except error-cause enrichment, type guards, and boundary parsers. */
export const noUnknownParametersRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow explicitly unknown function parameters except `cause`, type guards, and named boundary parsers returning a concrete type.",
    },
    messages: {
      unknownParameter:
        "Parameter `{{parameter}}` leaves input unparsed. Accept a named domain type; run a type guard, schema, or boundary parser at the I/O boundary before calling this function.",
    },
  },
  createOnce(context) {
    const checkParameters = (node: ParameterOwner) => {
      if (isBoundaryDecoder(node)) return;
      for (const parameter of node.params) {
        const annotation = parameterAnnotation(parameter);
        if (annotation?.typeAnnotation.type !== "TSUnknownKeyword") continue;
        const name = parameterName(parameter, context.sourceCode.getText(parameter));
        if (name === "cause") continue;
        context.report({
          node: annotation.typeAnnotation,
          messageId: "unknownParameter",
          data: { parameter: name },
        });
      }
    };

    return {
      ArrowFunctionExpression: checkParameters,
      FunctionDeclaration: checkParameters,
      FunctionExpression: checkParameters,
      TSCallSignatureDeclaration: checkParameters,
      TSConstructSignatureDeclaration: checkParameters,
      TSConstructorType: checkParameters,
      TSDeclareFunction: checkParameters,
      TSEmptyBodyFunctionExpression: checkParameters,
      TSFunctionType: checkParameters,
      TSMethodSignature: checkParameters,
    };
  },
});
