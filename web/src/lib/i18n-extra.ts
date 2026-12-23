// Strings for screens that load on demand (card details, list actions, team
// pages, notifications list). Import this module from those screens; it is
// bundled with them, not with the first board load.
import extra from "@/locales/en/extra.json";
import { addStrings } from "./i18n";

addStrings(extra);
