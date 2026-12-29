"""Extract real Python comment tokens using the standard library tokenizer"""

import json
import sys
import tokenize


def comments_in(path: str):
    with tokenize.open(path) as source:
        for token in tokenize.generate_tokens(source.readline):
            if token.type == tokenize.COMMENT:
                yield {"path": path, "line": token.start[0], "text": token.string}


if __name__ == "__main__":
    try:
        print(json.dumps([item for path in sys.argv[1:] for item in comments_in(path)]))
    except (OSError, tokenize.TokenError) as error:
        sys.exit(str(error))
