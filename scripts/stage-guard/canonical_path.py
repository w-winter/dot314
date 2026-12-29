"""Extract Python expressions, token lines, and comments for canonical-path rules"""

import ast
from bisect import bisect_left
import json
import sys
import tokenize
from itertools import chain


def is_default_op(node: ast.AST) -> bool:
    return (isinstance(node, ast.BoolOp) and isinstance(node.op, ast.Or)) or isinstance(node, ast.IfExp)


def branch_result(body: list[ast.stmt]) -> ast.AST | None:
    if len(body) != 1:
        return None
    stmt = body[0]
    if isinstance(stmt, ast.Return):
        return stmt.value
    if isinstance(stmt, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
        return stmt
    return None


def expressions(tree: ast.Module):
    for node in ast.walk(tree):
        if isinstance(node, ast.BoolOp) and isinstance(node.op, ast.Or):
            yield "CPL001", node, None
        elif isinstance(node, ast.IfExp):
            yield "CPL001", node, None
            yield "CPL002", node, None
        elif isinstance(node, ast.If):
            yield "CPL002", node.test, branch_result(node.body)
        elif (
            (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "hasattr")
            or (isinstance(node, ast.Compare) and any(isinstance(op, ast.In) for op in node.ops))
        ):
            yield "CPL002", node, None


def argument_names(owner: ast.keyword | ast.arguments, node: ast.AST):
    if isinstance(owner, ast.keyword):
        if owner.arg:
            yield ast.Name(id=owner.arg, lineno=owner.lineno, col_offset=owner.col_offset)
        return
    # Positional defaults align with the last parameters; keyword-only defaults include empty slots
    positional = owner.posonlyargs + owner.args
    defaults = zip(reversed(positional), reversed(owner.defaults))
    for parameter, default in chain(defaults, zip(owner.kwonlyargs, owner.kw_defaults)):
        if default is node:
            yield ast.Name(id=parameter.arg, lineno=parameter.lineno, col_offset=parameter.col_offset)
            return


def context_nodes(node: ast.AST, parents: dict[ast.AST, ast.AST]):
    while not isinstance(node, ast.stmt):
        owner = parents[node]
        if isinstance(owner, ast.Call):
            yield owner.func
        elif isinstance(owner, (ast.keyword, ast.arguments)):
            yield from argument_names(owner, node)
        elif isinstance(owner, ast.Dict) and node in owner.values:
            key = owner.keys[owner.values.index(node)]
            if key is not None:
                yield key
        elif isinstance(owner, ast.Assign):
            yield from owner.targets
        elif isinstance(owner, (ast.AnnAssign, ast.AugAssign, ast.NamedExpr)):
            yield owner.target
        node = owner


def node_span(node: ast.AST) -> tuple[tuple[int, int], tuple[int, int]] | None:
    start_line = getattr(node, "lineno", None)
    start_col = getattr(node, "col_offset", None)
    end_line = getattr(node, "end_lineno", start_line)
    end_col = getattr(node, "end_col_offset", start_col)
    if start_line is None or start_col is None or end_line is None or end_col is None:
        return None
    return (start_line, start_col), (end_line, end_col)


def token_line_in(
    tokens: list[tokenize.TokenInfo],
    starts: list[tuple[int, int]],
    start: tuple[int, int],
    end: tuple[int, int],
    text: str,
    last: bool,
) -> int:
    matched: int | None = None
    for idx in range(bisect_left(starts, start), len(tokens)):
        tok = tokens[idx]
        if tok.end > end:
            break
        if tok.type == tokenize.NAME and tok.string == text:
            matched = tok.start[0]
            if not last:
                return matched
    return matched if matched is not None else start[0]


def attribute_line(node: ast.Attribute, tokens: list[tokenize.TokenInfo], starts: list[tuple[int, int]]) -> int:
    span = node_span(node)
    if span is None:
        return node.lineno
    return token_line_in(tokens, starts, span[0], span[1], node.attr, last=True)


def default_op_lines(node: ast.AST, tokens: list[tokenize.TokenInfo], starts: list[tuple[int, int]]) -> list[int]:
    if isinstance(node, ast.BoolOp) and isinstance(node.op, ast.Or):
        lines: list[int] = []
        for left, right in zip(node.values, node.values[1:]):
            left_span = node_span(left)
            right_span = node_span(right)
            if left_span and right_span:
                lines.append(token_line_in(tokens, starts, left_span[1], right_span[0], "or", last=False))
        return lines or [node.lineno]
    if isinstance(node, ast.IfExp):
        body_span = node_span(node.body)
        test_span = node_span(node.test)
        if body_span and test_span:
            return [token_line_in(tokens, starts, body_span[1], test_span[0], "if", last=False)]
    return [getattr(node, "lineno", 1)]


def binding_names_for(node: ast.AST, parents: dict[ast.AST, ast.AST]) -> list[str]:
    names: list[str] = []
    for target in context_nodes(node, parents):
        if isinstance(parents.get(target), ast.Call):
            continue
        for term in ast.walk(target):
            if isinstance(term, ast.Name):
                names.append(term.id)
            elif isinstance(term, ast.Attribute):
                names.append(term.attr)
        break
    return names


def walk_node(
    node: ast.AST,
    in_result: bool,
    parents: dict[ast.AST, ast.AST],
    tokens: list[tokenize.TokenInfo],
    starts: list[tuple[int, int]],
    terms: list[dict[str, object]],
    defaults: list[dict[str, object]],
) -> None:
    start_idx = len(terms)
    if isinstance(node, ast.Name):
        terms.append({"kind": "id", "text": node.id, "line": node.lineno, "inResult": in_result})
    elif isinstance(node, ast.Attribute):
        terms.append({"kind": "id", "text": node.attr, "line": attribute_line(node, tokens, starts), "inResult": in_result})
    elif isinstance(node, ast.Constant) and isinstance(node.value, str):
        terms.append({"kind": "str", "text": node.value, "line": node.lineno, "inResult": in_result})
    for child in ast.iter_child_nodes(node):
        walk_node(child, in_result, parents, tokens, starts, terms, defaults)
    if is_default_op(node):
        child_ids = [term["text"] for term in terms[start_idx:] if term["kind"] == "id"]
        defaults.append({
            "lines": default_op_lines(node, tokens, starts),
            "inResult": in_result,
            "childIds": child_ids,
            "bindingIds": binding_names_for(node, parents) if in_result else [],
        })


def statement(node: ast.AST, parents: dict[ast.AST, ast.AST]) -> tuple[ast.stmt, bool]:
    is_value = False
    while not isinstance(node, ast.stmt):
        if isinstance(node, (ast.NamedExpr, ast.keyword, ast.Lambda, ast.arguments)):
            is_value = True
        node = parents[node]
    return node, is_value or isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.Return))


def parse_source(path: str) -> tuple[ast.Module, list[tokenize.TokenInfo], dict[str, str]]:
    with tokenize.open(path) as source:
        tree = ast.parse(source.read(), filename=path)
        source.seek(0)
        tokens = list(tokenize.generate_tokens(source.readline))
    comments = {str(tok.start[0]): tok.string for tok in tokens if tok.type == tokenize.COMMENT}
    return tree, tokens, comments


def extract_file(path: str) -> dict[str, object]:
    tree, tokens, comments = parse_source(path)
    starts = [tok.start for tok in tokens]
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    items: list[dict[str, object]] = []
    for rule, node, result in expressions(tree):
        owner, is_value = statement(node, parents)
        if rule == "CPL001" and not is_value:
            continue
        terms: list[dict[str, object]] = []
        defaults: list[dict[str, object]] = []
        walk_node(node, False, parents, tokens, starts, terms, defaults)
        for target in context_nodes(node, parents):
            walk_node(target, False, parents, tokens, starts, terms, defaults)
        if result is not None:
            walk_node(result, True, parents, tokens, starts, terms, defaults)
        items.append({
            "rule": rule,
            "path": path,
            "line": node.lineno,
            "endLine": node.end_lineno,
            "column": node.col_offset + 1,
            "statementLine": owner.lineno,
            "terms": terms,
            "defaults": defaults,
        })
    return {"path": path, "comments": comments, "items": items}


if __name__ == "__main__":
    try:
        print(json.dumps([extract_file(path) for path in sys.argv[1:]]))
    except (SyntaxError, OSError, tokenize.TokenError) as error:
        sys.exit(str(error))
