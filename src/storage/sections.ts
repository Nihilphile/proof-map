import { lexer, type Tokens } from 'marked';
import {
  type FactRef,
  type MarkdownSection,
  ProofMapError,
  type SectionSlug,
  isValidSectionSlug,
  parseFactId,
  parseSectionSlug,
} from '../domain/types.js';

const EXPLICIT_ANCHOR_RE = /^(.*?)\s*\{#([^}]+)\}\s*$/;
const ASCII_ONLY_RE = /^[\x00-\x7F]+$/;

function isHeadingToken(token: { readonly type: string }): token is Tokens.Heading {
  return token.type === 'heading';
}

function slugifyAsciiHeading(heading: string): SectionSlug | undefined {
  if (!ASCII_ONLY_RE.test(heading)) {
    return undefined;
  }
  const candidate = heading
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!isValidSectionSlug(candidate)) {
    return undefined;
  }
  return parseSectionSlug(candidate);
}

export function parseMarkdownSections(markdown: string): readonly MarkdownSection[] {
  const normalized = markdown.replaceAll('\r\n', '\n');
  const tokens = lexer(normalized);

  const sections: MarkdownSection[] = [];
  const explicitSlugs = new Set<SectionSlug>();
  const slugToIndex = new Map<SectionSlug, number>();

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || !isHeadingToken(token)) {
      continue;
    }
    if (token.depth !== 2 && token.depth !== 3) {
      continue;
    }

    const rawHeadingText = token.text.trim();
    const explicitMatch = EXPLICIT_ANCHOR_RE.exec(rawHeadingText);

    let slug: SectionSlug;
    let heading: string;
    let isExplicit: boolean;

    if (explicitMatch && explicitMatch[2] !== undefined) {
      heading = (explicitMatch[1] ?? '').trim();
      slug = parseSectionSlug(explicitMatch[2].trim());
      isExplicit = true;

      if (explicitSlugs.has(slug)) {
        throw new ProofMapError(
          'E_DUPLICATE_SECTION',
          `Duplicate explicit section anchor '{#${slug}}' in node markdown.`,
          { hint: 'Give each {#slug} anchor in the same node.md file a unique name.' },
        );
      }
      explicitSlugs.add(slug);
    } else {
      heading = rawHeadingText;
      const fallback = slugifyAsciiHeading(heading);
      if (fallback === undefined) {
        continue;
      }
      if (slugToIndex.has(fallback)) {
        continue;
      }
      slug = fallback;
      isExplicit = false;
    }

    let bodyRaw = '';
    for (let j = i + 1; j < tokens.length; j += 1) {
      const next = tokens[j];
      if (!next) continue;
      if (isHeadingToken(next) && next.depth <= token.depth) {
        break;
      }
      bodyRaw += next.raw;
    }

    const section: MarkdownSection = {
      slug,
      heading,
      level: token.depth,
      body: bodyRaw.trim(),
    };

    const existingIdx = slugToIndex.get(slug);
    if (existingIdx !== undefined && isExplicit) {
      sections[existingIdx] = section;
    } else {
      slugToIndex.set(slug, sections.length);
      sections.push(section);
    }
  }

  return sections;
}

export function parseFactRef(raw: string): FactRef {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ProofMapError('E_INVALID_FACT_REF', 'Fact reference must be non-empty.');
  }
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx === -1) {
    return { factId: parseFactId(trimmed) };
  }
  if (trimmed.indexOf('#', hashIdx + 1) !== -1) {
    throw new ProofMapError(
      'E_INVALID_FACT_REF',
      `Invalid fact reference '${raw}': multiple '#' separators found.`,
    );
  }
  const factPart = trimmed.slice(0, hashIdx);
  const sectionPart = trimmed.slice(hashIdx + 1);
  if (sectionPart.length === 0) {
    throw new ProofMapError(
      'E_INVALID_FACT_REF',
      `Invalid fact reference '${raw}': section slug after '#' cannot be empty.`,
    );
  }
  return {
    factId: parseFactId(factPart),
    section: parseSectionSlug(sectionPart),
  };
}

export function formatFactRef(ref: FactRef): string {
  return ref.section !== undefined ? `${ref.factId}#${ref.section}` : ref.factId;
}
