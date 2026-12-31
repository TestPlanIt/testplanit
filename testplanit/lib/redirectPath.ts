import { locales } from "~/i18n/navigation";
import { stripBasePath } from "~/lib/basePath";

// A backslash is a slash to a URL parser, and tabs and line breaks are dropped
// by it: none of them belongs in a path the app redirects to.
const SYNTAX_CHARACTERS = /[\\\u0000-\u001f\u007f]/;

const NO_ORIGIN = "http://path.invalid";

// A path that is parsed has no "." or ".." segment left. One with an empty
// segment is refused: "/.//host" becomes "//host", which is another site once
// it is sent back to a browser as a relative address.
function pathOf(url: URL): string | null {
  if (url.pathname.includes("//")) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * The app path a redirect value names, normalised: a rooted path, or an
 * absolute http(s) URL of one of `appOrigins` reduced to its path. Null for
 * anything else. A value with a scheme is never resolved against a base:
 * "https:other.example" is a relative reference there and another site
 * everywhere else.
 */
export function appPathOf(
  value: unknown,
  appOrigins: Iterable<string>
): string | null {
  if (typeof value !== "string" || SYNTAX_CHARACTERS.test(value)) return null;
  try {
    if (value.startsWith("/")) {
      if (value.startsWith("//")) return null;
      const rooted = new URL(value, NO_ORIGIN);
      return rooted.origin === NO_ORIGIN ? pathOf(rooted) : null;
    }
    const absolute = new URL(value);
    if (absolute.protocol !== "http:" && absolute.protocol !== "https:") {
      return null;
    }
    return [...appOrigins].includes(absolute.origin) ? pathOf(absolute) : null;
  } catch {
    return null;
  }
}

// The app's router adds the locale itself; a path that carries one would get two.
function withoutLocale(pathname: string): string {
  const [, first, ...rest] = pathname.split("/");
  if (!(locales as readonly string[]).includes(first)) return pathname;
  return `/${rest.join("/")}`;
}

/**
 * Where the browser goes after sign-in: the path the page was given when it
 * is inside the app, without the install's prefix and the locale, else the
 * home page.
 */
export function callbackPathInBrowser(value: unknown): string {
  const origins = typeof window === "undefined" ? [] : [window.location.origin];
  const path = appPathOf(value, origins);
  if (path === null) return "/";
  const cut = path.search(/[?#]/);
  const pathname = cut === -1 ? path : path.slice(0, cut);
  const rest = cut === -1 ? "" : path.slice(cut);
  return `${withoutLocale(stripBasePath(pathname))}${rest}`;
}
