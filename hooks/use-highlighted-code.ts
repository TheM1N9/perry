import * as React from "react"

import { loadHighlighter, readyHighlighter, type Highlighter } from "@/lib/highlighter"

export function useHighlightedCode(value: string, language: string) {
  // A trailing newline would render as an extra empty line.
  const code = value.endsWith("\n") ? value.slice(0, -1) : value
  // A language that has loaded already is highlighted in the first render; only
  // the first block of a language waits for it to load.
  const ready = readyHighlighter(language)
  const [loaded, setLoaded] = React.useState<{
    language: string
    highlighter: Highlighter | null
  } | null>(null)
  const highlighter = ready !== undefined ? ready : loaded?.language === language ? loaded.highlighter : null

  React.useEffect(() => {
    if (ready !== undefined) {
      return
    }

    let cancelled = false

    loadHighlighter(language)
      .then((next) => {
        if (!cancelled) {
          setLoaded({ language, highlighter: next })
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [language, ready])

  // The complete lines, highlighted. While the code streams, only the new
  // lines are tokenized, starting from the grammar state of the last one.
  const [done, setDone] = React.useState<{
    highlighter: typeof highlighter
    text: string
    lines: React.ReactNode[]
    state?: ReturnType<Highlighter["highlight"]>["state"]
  }>({ highlighter: null, text: "", lines: [] })

  let next = done

  if (next.highlighter !== highlighter || !code.startsWith(next.text)) {
    next = { highlighter, text: "", lines: [] }
  }

  const end = code.lastIndexOf("\n") + 1

  if (highlighter && end > next.text.length) {
    const result = next.text
      ? highlighter.highlight(code.slice(next.text.length, end - 1), next.state)
      // From the start (a block mounted again, or opened after its language
      // loaded): what was highlighted for the same code before is reused.
      : highlighter.highlightFromStart(code.slice(0, end - 1))

    next = {
      highlighter,
      text: code.slice(0, end),
      lines: [...next.lines, ...result.lines],
      state: result.state,
    }
  }

  if (next !== done) {
    setDone(next)
  }

  // The last line is still being written, so it is tokenized on every render.
  const tail = code.slice(end)

  return React.useMemo(() => {
    if (!highlighter) {
      return code.split("\n")
    }

    return [...next.lines, highlighter.highlight(tail, next.state).lines[0]]
  }, [code, highlighter, next, tail])
}
