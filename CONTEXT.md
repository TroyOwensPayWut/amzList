# Product Tagging

This context describes the files and outcomes involved when amzList evaluates Shopify products for Amazon tags.

## Language

**Source CSV**:
A user-owned file selected for product tagging. amzList never changes or deletes it.

**Imported Source**:
An app-owned copy of a Source CSV waiting to participate in a Run. Imported Sources with matching filenames remain distinct.
_Avoid_: Input file

**Run**:
One attempt to evaluate all Imported Sources that were pending when processing began.
_Avoid_: Batch, job

**Processed Products Export**:
The user-owned CSV containing rows from the successfully processed sources in a Run.
_Avoid_: Output file, result file

**Diagnostics**:
Evidence retained from the latest failed Run to support troubleshooting.
_Avoid_: Output folder, logs folder

**Finalized Run**:
A Run whose Processed Products Export was saved or explicitly discarded.
_Avoid_: Completed Run

**Discard Export**:
An explicit, irreversible decision not to retain a Run's Processed Products Export.
_Avoid_: Cancel
