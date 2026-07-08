import { buildConfig, parseCliOptions } from "./config.js"
import { runTagging } from "./run.js"
import { runAuthOnly } from "./shopify.js"

/** Runs the CLI workflow that reads rows, tags products, and writes a report. */
const main = async () => {
  const cliOptions = parseCliOptions()
  const config = buildConfig(cliOptions)

  if (config.authOnly) {
    await runAuthOnly(config)
    console.log("Shopify and Amazon Seller Central sessions are saved in the local browser profile.")
    return
  }

  await runTagging(config)
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(message)
  process.exitCode = 1
})
