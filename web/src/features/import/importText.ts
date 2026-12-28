// The words for what an imported workspace held, and for what went wrong.
import { ApiError } from "@/lib/api";
import type { ImportSummary, ImportWarning, Refusal } from "@/lib/api-imports";
import type { TT } from "@/features/v3/text";

/** What was in the file, in the order people think of it. */
export function amounts(tt: TT, s: ImportSummary): { key: string; label: string; n: number }[] {
  const n = (table: string) => s.created[table] ?? 0;
  return [
    { key: "boards", label: tt("import.boards", "Boards"), n: n("boards") },
    { key: "lists", label: tt("import.lists", "Lists"), n: n("lists") },
    { key: "cards", label: tt("import.cards", "Cards"), n: n("cards") },
    { key: "archived", label: tt("import.archived", "Archived (part of these)"), n: s.archived.boards + s.archived.lists + s.archived.cards },
    { key: "checklist_items", label: tt("import.items", "Checklist items"), n: n("checklist_items") },
    { key: "comments", label: tt("import.comments", "Comments"), n: n("comments") },
    { key: "attachments", label: tt("import.attachments", "Attachments"), n: n("attachments") },
    { key: "links", label: tt("import.links", "Links between cards"), n: n("card_links") + n("card_dependencies") },
    { key: "templates", label: tt("import.templates", "Templates"), n: n("templates") },
    { key: "automations", label: tt("import.automations", "Automations (turned off)"), n: n("automations") },
  ];
}

/** Rows of the file that weren't taken over, leaving out what never is. */
export const skipped = (s: ImportSummary) =>
  Object.entries(s.in_file)
    .filter(([table]) => ["boards", "lists", "cards", "checklist_items", "comments", "attachments", "templates", "automations", "card_links", "card_dependencies"].includes(table))
    .reduce((sum, [table, n]) => sum + Math.max(0, n - (s.created[table] ?? 0)), 0);

export function warningText(tt: TT, w: ImportWarning): string {
  const name = w.name ?? "";
  switch (w.code) {
    case "counts_differ":
      return tt("import.w.counts", "The totals written in the file don't match what is in it. Compare the numbers with the original workspace.");
    case "extension_unknown":
      return tt("import.w.extension", "Extension “{{name}}” isn't known here and stays off.", { name });
    case "extension_settings":
      return tt("import.w.extensionSettings", "Extension “{{name}}” starts with its usual settings; the ones in the file can't be used.", { name });
    case "template_unusable":
      return tt("import.w.template", "Template “{{name}}” can't be used and was left out.", { name });
    case "field_options":
      return tt("import.w.fieldOptions", "Some choices of the custom field “{{name}}” were left out.", { name });
    case "automation_unusable":
      return tt("import.w.automation", "Automation “{{name}}” can't be used and was left out.", { name });
    case "recurrence_unknown":
      return tt("import.w.recurrence", "“{{name}}” no longer repeats: its repeat setting isn't known here.", { name });
    case "label_elsewhere":
      return tt("import.w.label", "Labels of another board were left out.");
    case "field_value":
      return tt("import.w.fieldValue", "Custom field values that don't fit their field were left out.");
    case "blocked_by_itself":
      return tt("import.w.blocked", "“{{name}}” blocked itself; that link was left out.", { name });
    case "link_repeated":
      return tt("import.w.link", "Links between cards that were there twice came in once.");
    case "link_unsafe":
      return tt("import.w.unsafe", "The link “{{name}}” has an address that isn't allowed and was left out.", { name });
    case "file_missing":
      return tt("import.w.fileMissing", "The uploaded file “{{name}}” isn't in the export. Its name stays on the card.", { name });
    case "file_damaged":
    case "file_changed":
      return tt("import.w.fileDamaged", "The uploaded file “{{name}}” is damaged and wasn't taken over. Its name stays on the card.", { name });
    case "file_too_large":
      return tt("import.w.fileLarge", "The uploaded file “{{name}}” is larger than this installation allows. Its name stays on the card.", { name });
    case "theme_unknown":
      return tt("import.w.theme", "The workspace theme isn't known here. The usual one is used.");
    case "logo_unusable":
      return tt("import.w.logo", "The logo can't be used. Choose one in the workspace settings.");
    case "background_unknown":
      return tt("import.w.background", "A board background isn't known here. The usual one is used.");
    case "color_unknown":
      return tt("import.w.color", "A colour isn't known here and became gray.");
    case "priority_unknown":
      return tt("import.w.priority", "A priority isn't known here and was left out.");
    case "date_invalid":
      return tt("import.w.date", "Dates that can't be read were left out.");
    case "reminder_invalid":
      return tt("import.w.reminder", "Reminder times that aren't known here were left out.");
    default:
      return tt("import.w.other", "Something in the file isn't known here and was left out.");
  }
}

/** Why a file can't be imported, and what to do about it. */
export function refusalText(tt: TT, r: Refusal): string {
  switch (r.code) {
    case "import_not_export":
      return tt("import.r.notExport", "This isn't a workspace export. Choose the .zip or .json file that “Export workspace” made.");
    case "import_newer_format":
      return tt("import.r.newer", "This export was made by a newer version of Kanban Craft. Update this installation, then try again.");
    case "import_unknown_format":
      return tt("import.r.version", "This export has a format version that Kanban Craft doesn't know.");
    case "import_incomplete":
      return tt("import.r.incomplete", "The file ends too early, as if a download was cut off. Download the export again.");
    case "import_too_large":
      return tt("import.r.tooLarge", "There is more in this file than one import can take.");
    case "import_unsafe":
      return tt("import.r.unsafe", "This ZIP file is put together in an unsafe way, so it wasn't opened. Export the workspace again.");
    case "import_encrypted":
      return tt("import.r.encrypted", "This ZIP file has a password. Choose the file as it was downloaded.");
    case "import_zip_unsupported":
      return tt("import.r.zip", "This ZIP file was packed again in a way that can't be read. Choose the file as it was downloaded.");
    case "import_manifest":
    case "import_checksum":
      return tt("import.r.changed", "The file was changed or damaged after it was exported. Choose the original, or export the workspace again.");
    case "import_over_storage":
      return tt("import.r.storage", "The uploaded files need more room than one workspace may use here. Ask the person who runs this installation, or import the JSON file without uploads.");
    case "import_unknown_person":
      return tt("import.r.person", "Someone named in the file isn't in its list of people. The file is damaged; export the workspace again.");
    default:
      return tt("import.r.damaged", "The file is damaged: some of what is in it doesn't fit together. Export the workspace again.");
  }
}

/** Where it stopped, for someone who looks into the file. */
export const refusalPlace = (tt: TT, r: Refusal) =>
  r.table ? tt("import.r.place", "Found in: {{table}}, entry {{row}}{{column}}", { table: r.table, row: r.row ?? "?", column: r.column ? ` (${r.column})` : "" }) : null;

/** Null: not an import error, so the usual words fit. */
export function problemText(tt: TT, code: string): string | null {
  switch (code) {
    case "import_running":
      return tt("import.e.running", "You have another import going. Wait until it is finished, or cancel it.");
    case "import_busy":
      return tt("import.e.busy", "Other imports are running. Try again in a moment.");
    case "import_file_too_large":
      return tt("import.e.tooLarge", "This file is larger than this installation takes.");
    case "empty_file":
      return tt("import.e.empty", "This file is empty.");
    case "import_upload_stopped":
      return tt("import.e.stopped", "The file didn't arrive completely. Try again.");
    case "import_disk_full":
      return tt("import.e.disk", "The disk of the Kanban Craft computer is full. Make room, then try again.");
    case "cancelled":
      return tt("import.e.cancelled", "The import was cancelled.");
    case "import_storage":
    case "import_database":
      return tt("import.e.failed", "Something went wrong while it was brought in. Try again.");
    default:
      return null;
  }
}

export const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : "");
