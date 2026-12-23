import * as React from "react"
import {
  createHighlighterCore,
  type GrammarState,
  type HighlighterCore,
} from "shiki/core"
import { createJavaScriptRegexEngine } from "shiki/engine/javascript"

// Add the languages you need. Each one loads the first time it is used.
const languages = {
  bash: () => import("shiki/langs/shellscript.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
}

const aliases: Record<string, keyof typeof languages> = {
  js: "javascript",
  md: "markdown",
  py: "python",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  ts: "typescript",
  yml: "yaml",
  zsh: "bash",
}

let highlighter: Promise<HighlighterCore> | undefined

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    themes: [
      import("shiki/themes/github-light.mjs"),
      import("shiki/themes/github-dark.mjs"),
    ],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  })

  return highlighter
}

function getLanguage(language: string) {
  const name = language.toLowerCase()

  if (name === "ansi") {
    return name
  }

  if (name in languages) {
    return name as keyof typeof languages
  }

  return aliases[name] ?? null
}

export type Highlighter = ReturnType<typeof makeHighlighter>

// One highlighter per language once it has loaded, so a code block mounted
// after that is highlighted in its first render instead of showing plain text
// for a moment first. Keyed by the languages listed above, so it stays small.
const ready = new Map<string, Highlighter>()

// Highlighted code from the start of a block, kept so a block mounted again
// (a chat opened again, earlier messages loaded) is not tokenized again: the
// least recently used goes first, bounded by the code kept, and a block over a
// quarter of that is never kept.
const KEPT_CHARS = 200_000
const kept = new Map<string, ReturnType<Highlighter["highlight"]>>()
let keptChars = 0

// The highlighter for a language that has loaded, null for a language that is
// not listed, or undefined while it is still loading (loadHighlighter).
export function readyHighlighter(language: string): Highlighter | null | undefined {
  const lang = getLanguage(language)

  return lang ? ready.get(lang) : null
}

// Loads a language and returns a highlighter for it, or null for a language
// that is not listed.
export async function loadHighlighter(language: string) {
  const lang = getLanguage(language)

  if (!lang) {
    return null
  }

  const loaded = ready.get(lang)

  if (loaded) {
    return loaded
  }

  const shiki = await getHighlighter()

  if (lang !== "ansi" && !shiki.getLoadedLanguages().includes(lang)) {
    await shiki.loadLanguage(languages[lang])
  }

  const made = ready.get(lang) ?? makeHighlighter(shiki, lang)
  ready.set(lang, made)

  return made
}

function makeHighlighter(shiki: HighlighterCore, lang: keyof typeof languages | "ansi") {
  // Returns one React node per line, and the grammar state after the last
  // line. Pass that state back to continue where the code left off.
  function highlight(code: string, state?: GrammarState) {
    const tokenize = (text: string) =>
      shiki.codeToTokens(text, {
        lang,
        themes: { light: "github-light", dark: "github-dark" },
        defaultColor: false,
        grammarState: state,
      }).tokens

    // ANSI has no grammar state, so each line is tokenized on its own and
    // gets the same colors whether it arrives in one piece or streams.
    const tokens =
      lang === "ansi"
        ? code.split("\n").flatMap((line) => tokenize(line))
        : tokenize(code)

    return {
      lines: tokens.map((line) =>
        line.map((token, index) => (
          <span
            key={index}
            style={token.htmlStyle as React.CSSProperties}
            className="text-(--shiki-light) dark:text-(--shiki-dark)"
          >
            {token.content}
          </span>
        ))
      ),
      state: shiki.getLastGrammarState(tokens),
    }
  }

  // The same as highlight(code) from the start of a block, kept for the next
  // time the same code is highlighted from its start.
  function highlightFromStart(code: string) {
    if (code.length > KEPT_CHARS / 4) {
      return highlight(code)
    }

    const key = `${lang}\u0000${code}`
    const hit = kept.get(key)

    if (hit) {
      kept.delete(key)
      kept.set(key, hit)

      return hit
    }

    const result = highlight(code)
    kept.set(key, result)
    keptChars += key.length

    for (const [old] of kept) {
      if (keptChars <= KEPT_CHARS) {
        break
      }

      kept.delete(old)
      keptChars -= old.length
    }

    return result
  }

  // highlightFromStart ahead of time, for code that will be kept: a block too long to keep is left for when it shows.
  function keepAhead(code: string) {
    if (code.length <= KEPT_CHARS / 4) {
      highlightFromStart(code)
    }
  }

  return { highlight, highlightFromStart, keepAhead }
}

// Returns one React node per line, or null for a language that is not listed.
export async function highlightCode(code: string, language: string) {
  const highlighter = await loadHighlighter(language)

  return highlighter ? highlighter.highlight(code).lines : null
}
