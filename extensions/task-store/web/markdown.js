// Turn Markdown into DOM nodes. `marked` only tokenizes. Text is always inserted literally, so tasks cannot add
// markup, scripts, styles or remote content to the page.
import { lexer } from "/marked.js";

/** Return the URL if a click may open it. Relative links, scripts, files and other schemes stay plain text. */
export function safeUrl(text) {
    const url = URL.parse(text);
    return url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : null;
}

function element(tag, children = []) {
    const node = document.createElement(tag);
    node.append(...children);
    return node;
}

function renderLink({ href, tokens }) {
    const url = safeUrl(href);
    const label = renderTokens(tokens);
    if (!url) return [...label, ` (${href})`];
    const link = element("a", label);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = url;
    return [link];
}

function renderList({ ordered, start, items }) {
    const list = element(ordered ? "ol" : "ul", items.map(item => element("li", renderTokens(item.tokens))));
    if (ordered && start !== 1) list.start = start;
    return [list];
}

function renderTable({ header, rows }) {
    const row = (tag, cells) => element("tr", cells.map(cell => element(tag, renderTokens(cell.tokens))));
    return [element("table", [element("thead", [row("th", header)]), element("tbody", rows.map(cells => row("td", cells)))])];
}

const containers = { paragraph: "p", blockquote: "blockquote", strong: "strong", em: "em", del: "del" };

function renderToken(token) {
    if (containers[token.type]) return [element(containers[token.type], renderTokens(token.tokens))];
    switch (token.type) {
        case "space":
        case "def":
            return [];
        case "heading": return [element("h" + token.depth, renderTokens(token.tokens))];
        case "text": return token.tokens ? renderTokens(token.tokens) : [token.text];
        case "escape": return [token.text];
        case "code": return [element("pre", [element("code", [token.text])])];
        case "codespan": return [element("code", [token.text])];
        case "checkbox": return [token.checked ? "☑ " : "☐ "];
        case "br": return [element("br")];
        case "hr": return [element("hr")];
        case "link": return renderLink(token);
        case "image": return [`[Image: ${token.text}] (${token.href})`];
        case "list": return renderList(token);
        case "table": return renderTable(token);
        // Raw HTML and any token type added by a later release of marked.
        default: return [token.raw];
    }
}

function renderTokens(tokens) {
    return tokens.flatMap(renderToken);
}

export function renderMarkdown(text) {
    const fragment = document.createDocumentFragment();
    fragment.append(...renderTokens(lexer(text)));
    return fragment;
}
