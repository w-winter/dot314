import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Type } from "typebox";
import { Check } from "typebox/value";

const hitSchema = Type.Object({ rowid: Type.Integer(), marked: Type.String() });

// Quote every term so punctuation joins words into a phrase and FTS operators stay literal.
export function keywordExpression(keywords: string): string {
    const terms = keywords.match(/"[^"]*"|[^\s"]+|"/gu);
    if (!terms) throw new Error("Supply at least one keyword.");
    return terms.map(term => {
        if (term === '"') throw new Error("Close the quoted phrase in keywords.");
        if (!/[\p{L}\p{N}\p{Co}]/u.test(term)) throw new Error("Each keyword needs a word. Use query for literal punctuation.");
        if (term.startsWith('"')) return term;
        return term.endsWith("*") ? '"' + term.slice(0, -1) + '"*' : '"' + term + '"';
    }).join(" AND ");
}

/** Rank only the selected texts. Return UTF-16 offsets into the originals, never the highlighted copy. */
export function rankedHits(texts: (string | undefined)[], expression: string, start: number, limit: number, signal?: AbortSignal) {
    const db = new DatabaseSync(":memory:");
    try {
        db.exec("PRAGMA temp_store=MEMORY; CREATE VIRTUAL TABLE history USING fts5(body); BEGIN");
        const insert = db.prepare("INSERT INTO history(rowid, body) VALUES (?, ?)");
        for (const [position, text] of texts.entries()) {
            signal?.throwIfAborted();
            // SQLite's highlight drops NULs, so substitute a separator of the same width in the index.
            if (text !== undefined) insert.run(position, text.replaceAll("\0", " "));
        }
        db.exec("COMMIT");

        const marker = randomUUID();
        const search = db.prepare(
            "SELECT rowid, highlight(history, 0, ?, ?) AS marked FROM history WHERE history MATCH ? ORDER BY rank, rowid DESC LIMIT ? OFFSET ?",
        );
        const hits = [];
        for (const row of search.iterate(marker, marker, expression, limit, start)) {
            signal?.throwIfAborted();
            if (!Check(hitSchema, row)) throw new Error("Unexpected history search result.");
            const index = row.marked.indexOf(marker);
            const end = row.marked.indexOf(marker, index + marker.length);
            if (index < 0 || end < 0) throw new Error("Missing match in highlighted history.");
            const text = texts[row.rowid];
            if (text === undefined) throw new Error("Missing indexed history entry.");
            hits.push({ position: row.rowid, text, index, length: end - index - marker.length });
        }
        return hits;
    } finally {
        db.close();
    }
}
