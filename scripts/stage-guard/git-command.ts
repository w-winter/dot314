const takesValue = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);

export function stages(words: Iterable<string>) {
    let value = false;
    for (const word of words) {
        if (value) {
            value = false;
            continue;
        }
        if (!word.startsWith("-")) return word === "add" || word === "stage";
        value = takesValue.has(word);
    }
    return false;
}

export function stagingCommand(tail: string) {
    const words = tail.matchAll(/(?:[^\s'"\\;&|<>()]|\\.|"[^"]*"|'[^']*')+|[;&|<>()]/g);
    return stages(Array.from(words, ([word]) => word.replace(/['"\\]/g, "")));
}

export function absoluteAdd(text: string) {
    const command = text.replaceAll('\\"', '"');
    for (const match of command.matchAll(/\/(?:usr\/bin|opt\/homebrew\/bin)\/git['"]?(?=\s)/g)) {
        if (stagingCommand(command.slice(match.index + match[0].length))) return true;
    }
    return false;
}
