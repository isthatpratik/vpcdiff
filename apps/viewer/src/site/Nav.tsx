import { useEffect, useState } from "react";
import { MenuIcon, XIcon } from "@/components/litt/icons";
import { Wordmark } from "../shared/brand.tsx";
import { GithubLink } from "../shared/github.tsx";
import { ThemeToggle } from "../shared/theme.tsx";
import { Cta } from "./Cta.tsx";
import { Divider } from "./rails.tsx";

const NAV_LINKS: [string, string][] = [
  ["How it works", "#how"],
  ["Coverage", "#coverage"],
  ["FAQ", "#faq"],
  ["Security", "security/"],
];

/**
 * A nav link whose underline sits 2px under the text (on the inner span, so padding
 * never moves it) and draws in from the left on hover, with a strong ease-out.
 */
function NavLink({ href, children, current = false }: { href: string; children: string; current?: boolean }) {
  return (
    <a href={href} aria-current={current ? "page" : undefined} className={`group inline-flex px-2 py-2 transition-colors duration-200 hover:text-litt-fg focus-visible:outline-2 focus-visible:outline-litt-focus ${current ? "text-litt-fg" : ""}`}>
      <span className="relative after:absolute after:inset-x-0 after:-bottom-[3px] after:h-px after:origin-right after:scale-x-0 after:bg-current after:transition-transform after:duration-300 after:ease-[cubic-bezier(0.23,1,0.32,1)] [@media(hover:hover)]:group-hover:after:origin-left [@media(hover:hover)]:group-hover:after:scale-x-100">
        {children}
      </span>
    </a>
  );
}

/**
 * The nav sits between the rails like a section of its own, over a frosted canvas.
 * `base` is the way back to the landing page: "" on the landing page, "../" on a subpage.
 * `current` marks the page's own link.
 */
export function Nav({ base, current }: { base: "" | "../"; current?: string }) {
  const links = NAV_LINKS.map(([l, h]): [string, string] => [l, h.startsWith("#") ? `${base}${h}` : base ? (h === "security/" ? "./" : `${base}${h}`) : `./${h}`]);
  // The phone menu: the section links (hidden on small screens), the theme, and GitHub.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const icon = "absolute inset-0 m-auto size-4 transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none";
  return (
    <header className="intro-nav fixed inset-x-0 top-0 z-40 bg-litt-canvas/75 backdrop-blur-xl">
      <div className="intro-rail relative mx-3 border-x border-litt-line sm:mx-6 xl:mx-auto xl:max-w-[1200px]">
        <nav aria-label="Main" className="grid h-16 grid-cols-[1fr_auto] items-center gap-4 px-4 md:grid-cols-[1fr_auto_1fr] md:px-6">
          <ul className="hidden items-center gap-1 text-litt-small text-litt-fg-subtle md:flex">
            {links.map(([l, h]) => (
              <li key={h}>
                <NavLink href={h} current={l === current}>{l}</NavLink>
              </li>
            ))}
          </ul>
          <a href={base || "./"} aria-label="vpcdiff home" className="flex h-10 items-center gap-2 focus-visible:outline-2 focus-visible:outline-litt-focus md:justify-self-center">
            <Wordmark size={18} />
          </a>
          <div className="flex items-center justify-end gap-1">
            <span className="hidden sm:inline-flex">
              <ThemeToggle className="text-litt-fg-muted hover:bg-litt-surface-2 hover:text-litt-fg" />
            </span>
            <span className="hidden sm:inline-flex [&_a]:rounded-full">
              <GithubLink />
            </span>
            <button
              type="button"
              aria-expanded={open}
              aria-controls="phone-menu"
              aria-label={open ? "Close menu" : "Open menu"}
              onClick={() => setOpen((v) => !v)}
              className="relative grid size-10 place-items-center rounded-[6px] text-litt-fg-muted transition-colors duration-200 hover:bg-litt-surface-2 hover:text-litt-fg focus-visible:outline-2 focus-visible:outline-litt-focus md:hidden"
            >
              <MenuIcon aria-hidden="true" className={`${icon} ${open ? "scale-75 rotate-90 opacity-0" : "opacity-100"}`} />
              <XIcon aria-hidden="true" className={`${icon} ${open ? "opacity-100" : "scale-75 -rotate-90 opacity-0"}`} />
            </button>
            <span className="ml-2">
              <Cta href={`${base || "./"}app/`} primary size="sm">
                Try it
              </Cta>
            </span>
          </div>
        </nav>
        <div id="phone-menu" inert={!open} className={`grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none md:hidden ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
          <div className="min-h-0 overflow-hidden">
            <ul className="grid border-t border-litt-line px-4 py-2">
              {links.map(([l, h], i) => (
                <li key={h} className={`transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${open ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0"}`} style={{ transitionDelay: open ? `${60 + i * 50}ms` : "0ms" }}>
                  <a href={h} onClick={() => setOpen(false)} className="flex h-12 items-center text-base text-litt-fg-muted transition-colors duration-200 hover:text-litt-fg focus-visible:outline-2 focus-visible:outline-litt-focus">
                    {l}
                  </a>
                </li>
              ))}
              <li className="flex items-center gap-2 border-t border-litt-line py-3">
                <ThemeToggle className="text-litt-fg-muted hover:bg-litt-surface-2 hover:text-litt-fg" />
                <GithubLink />
              </li>
            </ul>
          </div>
        </div>
      </div>
      <Divider dots />
    </header>
  );
}
