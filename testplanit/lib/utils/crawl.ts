/**
 * Crawl helper utilities.
 *
 * Provides building blocks for the BFS web crawler:
 * - extractLinks: parse same-domain HTTP/HTTPS hrefs from HTML
 * - normalizeUrl: strip URL fragments for deduplication
 * - hashContent: SHA-256 hash for near-duplicate detection
 * - fetchRobots: fetch and parse robots.txt for a given origin
 */

import * as cheerio from "cheerio";
import { createHash } from "node:crypto";
import robotsParser from "robots-parser";
import { ssrfSafeFetch } from "./ssrf";

/**
 * Extract same-domain links from HTML.
 * Only returns HTTP/HTTPS links whose hostname exactly matches allowedHostname.
 *
 * @param html              Raw HTML string
 * @param baseUrl           Base URL to resolve relative hrefs against
 * @param allowedHostname   Only links with this exact hostname are returned
 * @returns                 Array of absolute URLs (no duplicates guaranteed by BFS visited set)
 */
export function extractLinks(
  html: string,
  baseUrl: string,
  allowedHostname: string
): string[] {
  const $ = cheerio.load(html);
  const links: string[] = [];

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    try {
      const resolved = new URL(href, baseUrl);
      if (
        (resolved.protocol === "https:" || resolved.protocol === "http:") &&
        resolved.hostname === allowedHostname
      ) {
        links.push(resolved.href);
      }
    } catch {
      // malformed href — skip
    }
  });

  return links;
}

/**
 * Normalize URL by stripping the fragment identifier (#section).
 * Fragments are client-side only and do not affect server content, so removing
 * them prevents crawling the same page multiple times via different anchors.
 *
 * @param url  URL string to normalize
 * @returns    URL without fragment, or the original string if parsing fails
 */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * Compute a SHA-256 hex digest of the given text.
 * Used for near-duplicate detection by hashing the first N characters of
 * extracted Markdown content before adding a page to the results set.
 *
 * @param text  Input string to hash
 * @returns     64-character lowercase hex string
 */
export function hashContent(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A robots.txt larger than this is ignored (the same limit Google applies). */
const ROBOTS_MAX_BYTES = 500 * 1024;

/**
 * Fetch and parse robots.txt for the given origin.
 *
 * Returns null if robots.txt is unavailable (404, non-OK status, network error,
 * timeout, or an address the crawl may not reach) — callers should treat null
 * as "no restrictions".
 *
 * The request goes through ssrfSafeFetch like every page of the crawl, so a
 * private or internal address is never contacted for its robots.txt either.
 *
 * @param origin  URL origin, e.g. "https://example.com"
 * @returns       robots-parser instance, or null on any failure
 */
export async function fetchRobots(
  origin: string
): Promise<ReturnType<typeof robotsParser> | null> {
  try {
    const robotsUrl = `${origin}/robots.txt`;
    const { body, status } = await ssrfSafeFetch(robotsUrl, {
      allowHttp: true,
      anyContentType: true,
      timeoutMs: 5000,
      maxBytes: ROBOTS_MAX_BYTES,
    });
    if (status < 200 || status >= 300) return null;
    return robotsParser(robotsUrl, body);
  } catch {
    return null;
  }
}
