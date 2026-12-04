"use strict";

// Lightweight Turtle subject index for full-context mode, where no RDF retrieval is observed.
// It only finds ontology concepts whose names, labels, aliases or mapped columns appear in an answer
// (a declared mention, not proof of retrieval or reasoning). Python/rdflib is not required.

const SCHEMA_TYPES = new Set(["owl:Class", "owl:ObjectProperty", "owl:AnnotationProperty",
  "owl:DatatypeProperty", "owl:Ontology", "owl:TransitiveProperty", "owl:SymmetricProperty"]);
const ALIAS_PREDICATES = new Set(["rdfs:label", "skos:altLabel", "grlo:physicalColumn", "grlo:localTerm"]);

function splitOutside(text, separator) {
  const parts = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\"" && text[i - 1] !== "\\") quoted = !quoted;
    const boundary = !quoted && char === separator && (separator !== "." ||
      (/\s/.test(text[i - 1] || " ") && /\s/.test(text[i + 1] || " ")));
    if (boundary) { parts.push(current.trim()); current = ""; } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.filter(Boolean);
}

const literal = (token) => token.match(/^"((?:[^"\\]|\\.)*)"/)?.[1];
const words = (name) => name.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().trim();
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function indexTurtle(ttl) {
  const body = ttl.split(/\r?\n/).filter((line) => !/^\s*(#|@prefix)/.test(line)).join("\n");
  const subjects = new Map();
  for (const statement of splitOutside(body, ".")) {
    const subject = statement.match(/^(grlo:[A-Za-z0-9_]+)\s/)?.[1];
    if (!subject) continue;
    const entry = subjects.get(subject) || { id: subject, label: "", types: [], relationships: [], aliases: [], ttl: [] };
    entry.ttl.push(statement.replace(/\s+/g, " ") + " .");
    const clauses = splitOutside(statement.slice(subject.length).trim(), ";");
    for (const clause of clauses) {
      const [predicate, ...rest] = clause.split(/\s+/);
      for (const object of splitOutside(rest.join(" "), ",")) {
        const name = predicate === "a" ? "rdf:type" : predicate;
        if (predicate === "a") entry.types.push(object);
        if (/^grlo:[A-Za-z0-9_]+$/.test(object)) entry.relationships.push({ predicate: name, target: object });
        const value = literal(object);
        if (value !== undefined && ALIAS_PREDICATES.has(predicate)) {
          entry.aliases.push(value);
          if (predicate === "rdfs:label" && !entry.label) entry.label = value;
        }
      }
    }
    subjects.set(subject, entry);
  }
  const index = new Map();
  for (const entry of subjects.values()) {
    if (entry.types.some((type) => SCHEMA_TYPES.has(type))) continue;
    const local = entry.id.slice(5);
    const terms = new Set(entry.aliases.map((alias) => alias.replace(/\s*\(.*?\)\s*/g, " ").trim()));
    if (/^[A-Z0-9]{2,5}$/.test(local)) terms.add(local); else terms.add(words(local));
    for (const column of entry.aliases.filter((alias) => /^[a-z]+_[a-z_]+$/.test(alias))) {
      terms.add(column.replace(/_(pct|days|local)$/, "").replace(/_/g, " "));
      const head = column.split("_")[0];
      if (head.length === 3 && !["avg", "new"].includes(head)) terms.add(head.toUpperCase());
    }
    const rule = entry.label.match(/\b[A-Z]{2,}-[A-Z]{2}-\d+\b/)?.[0];
    if (rule) terms.add(rule);
    index.set(entry.id, { id: entry.id, label: entry.label || local, ttl: entry.ttl.join("\n"),
      relationships: entry.relationships, terms: [...terms].filter((term) => term.length >= 2) });
  }
  return index;
}

// Short codes (CZ, APR, C2) must match case-sensitively as whole words; phrases match case-insensitively.
function mentionedSubjects(index, answer, limit = 12) {
  if (typeof answer !== "string" || !answer.trim()) return [];
  const found = [];
  for (const subject of index.values()) {
    let first = Infinity;
    const matched = [];
    for (const term of subject.terms) {
      const code = /^[A-Z0-9-]{2,12}$/.test(term);
      if (!code && term.length < 4) continue;
      const pattern = new RegExp(`(^|[^A-Za-z0-9_])${escape(term)}${code ? "" : "(?:e?s)?"}(?![A-Za-z0-9_])`,
        code ? "" : "i");
      const match = pattern.exec(answer);
      if (match) { matched.push(term); first = Math.min(first, match.index); }
    }
    if (matched.length) found.push({ id: subject.id, label: subject.label, matched, ttl: subject.ttl,
      relationships: subject.relationships, position: first });
  }
  return found.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)).slice(0, limit)
    .map(({ position, ...item }) => item);
}

module.exports = { indexTurtle, mentionedSubjects };
