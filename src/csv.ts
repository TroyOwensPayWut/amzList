import fs from "node:fs/promises"

import type { InputRow } from "./types.js"

/** Loads barcode rows from a TSV or CSV input file. */
export const readInputRows = async (filePath: string) => {
  const fileContents = await fs.readFile(filePath, "utf8")
  const rawLines = fileContents.split(/\r?\n/).filter((line) => line.trim().length > 0)

  if (rawLines.length === 0) {
    throw new Error("The input file is empty")
  }

  const delimiter = detectDelimiter(rawLines)

  return rawLines.map((rawLine, index) => {
    const fields = parseDelimitedLine(rawLine, delimiter)
    const barcode = fields[0]?.trim() || ""
    const status = fields.slice(1).join(delimiter).trim()

    return {
      lineNumber: index + 1,
      barcode,
      status,
      rawLine,
    } satisfies InputRow
  })
}

/** Filters the input down to rows that should receive the Amazon tag. */
export const getRowsToTag = (rows: InputRow[]) => {
  return rows.filter((row) => row.status.toLowerCase().includes("not in amazon"))
}

/** Detects whether the file is tab-delimited or comma-delimited. */
const detectDelimiter = (lines: string[]) => {
  const firstLine = lines[0] || ""

  if (firstLine.includes("\t")) {
    return "\t"
  }

  return ","
}

/** Parses a single delimited line while honoring quoted fields. */
const parseDelimitedLine = (line: string, delimiter: string) => {
  const fields: string[] = []
  let currentField = ""
  let insideQuotes = false

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    const nextCharacter = line[index + 1]

    if (character === '"') {
      if (insideQuotes && nextCharacter === '"') {
        currentField += '"'
        index += 1
        continue
      }

      insideQuotes = !insideQuotes
      continue
    }

    if (!insideQuotes && character === delimiter) {
      fields.push(currentField)
      currentField = ""
      continue
    }

    currentField += character
  }

  fields.push(currentField)
  return fields
}
