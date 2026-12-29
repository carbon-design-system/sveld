import path from "node:path";
import ts from "@typescript/typescript6";

const ROOT = path.join(import.meta.dir, "..");

const OPTIONS: ts.CompilerOptions = {
  strict: true,
  noEmit: true,
  // `skipLibCheck` would also skip the `.d.ts` files under test.
  skipDefaultLibCheck: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
};

// Parsing `lib.dom.d.ts` is most of a small program's time.
const libraryFiles = new Map<string, ts.SourceFile | undefined>();

/** Type-checks in-memory modules together; each error is keyed `<file>:<line>`. */
export function typeErrors(files: Record<string, string>, overrides: ts.CompilerOptions = {}): Map<string, string> {
  const options = { ...OPTIONS, ...overrides };
  const host = ts.createCompilerHost(options);
  const sources = new Map(Object.entries(files).map(([name, text]) => [path.join(ROOT, name), text]));
  const { getSourceFile, fileExists, readFile } = host;
  host.directoryExists = () => true;
  host.fileExists = (file) => sources.has(path.normalize(file)) || fileExists(file);
  host.readFile = (file) => sources.get(path.normalize(file)) ?? readFile(file);
  host.getSourceFile = (file, languageVersion) => {
    const text = sources.get(path.normalize(file));
    if (text !== undefined) return ts.createSourceFile(file, text, languageVersion);
    if (!libraryFiles.has(file)) libraryFiles.set(file, getSourceFile(file, languageVersion));
    return libraryFiles.get(file);
  };

  const program = ts.createProgram([...sources.keys()], options, host);
  const errors = new Map<string, string>();
  for (const { file, start = 0, messageText } of ts.getPreEmitDiagnostics(program)) {
    const line = file ? file.getLineAndCharacterOfPosition(start).line + 1 : 0;
    const key = `${file ? path.relative(ROOT, file.fileName).replaceAll("\\", "/") : "?"}:${line}`;
    if (!errors.has(key)) errors.set(key, ts.flattenDiagnosticMessageText(messageText, " "));
  }
  return errors;
}
