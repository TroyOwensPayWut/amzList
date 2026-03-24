import fs from "node:fs/promises"
import path from "node:path"

import type { InputRow } from "./types.js"

/** Loads barcode rows from a TSV or CSV input file. */
export const readInputRows = async (filePath: string) => {
  const fileContents = await fs.readFile(filePath, "utf8")
  const rawLines = fileContents.split(/\r?\n/).filter((line) => line.trim().length > 0)
  const sourceFileName = path.basename(filePath)

  if (rawLines.length === 0) {
    throw new Error("The input file is empty")
  }

  const delimiter = detectDelimiter(rawLines)

  return rawLines.map((rawLine, index) => {
    const fields = parseDelimitedLine(rawLine, delimiter)
    const barcode = fields[0]?.trim() || ""
    const status = fields.slice(1).join(delimiter).trim()

    return {
      sourceFileName,
      sourceFilePath: filePath,
      lineNumber: index + 1,
      barcode,
      status,
      rawLine,
    } satisfies InputRow
  })
}

/** Filters the input down to rows that contain a barcode to process. */
export const getRowsToProcess = (rows: InputRow[]) => {
  return rows.filter((row) => row.barcode.length > 0)
}

/** Detects whether the file is tab-delimited or comma-delimited. */
export const detectDelimiter = (lines: string[]) => {
  const firstLine = lines[0] || ""

  if (firstLine.includes("\t")) {
    return "\t"
  }

  return ","
}

/** Parses a single delimited line while honoring quoted fields. */
export const parseDelimitedLine = (line: string, delimiter: string) => {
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

/** Formats fields back into a TSV or CSV row, quoting when required. */
export const formatDelimitedLine = (fields: string[], delimiter: string) => {
  return fields
    .map((field) => {
      if (!field.includes(delimiter) && !field.includes('"') && !/[\r\n]/.test(field)) {
        return field
      }

      return `"${field.replace(/"/g, '""')}"`
    })
    .join(delimiter)
}
