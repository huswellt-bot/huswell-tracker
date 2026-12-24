/** One control in a form, reduced to what the user entered. */
export type FormEntry = { kind: "text" | "choice"; value: string };

/** An untouched number box may switch between empty and 0, which is not an edit. */
const normalize = ({ kind, value }: FormEntry) => {
  const trimmed = value.trim();
  return kind === "text" && trimmed !== "" && Number(trimmed) === 0 ? "" : trimmed;
};

export const formSnapshot = (entries: FormEntry[]) => JSON.stringify(entries.map(normalize));
