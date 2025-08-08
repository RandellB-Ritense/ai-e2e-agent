import type {Page} from "playwright";

export type DomNode = {
    tag?: string;
    id?: string;
    class?: string;
    text?: string;
    name?: string;
    aria?: string;
    role?: string;
    placeholder?: string;
    testid?: string;
    visible?: boolean;
};

export type ScanOptions = {
    includeHidden?: boolean; // default false
    maxNodes?: number;       // default 2000 (after filtering)
};

/**
 * Extracts a simplified DOM snapshot from the current page.
 * Returns only useful attributes for locator strategies.
 */
export async function extractDomElements(
    page: Page,
    opts: ScanOptions = {}
): Promise<DomNode[]> {
    const includeHidden = !!opts.includeHidden;
    const maxNodes = opts.maxNodes ?? 2000;

    const result = await page.evaluate(
        new Function(`
      function isVisible(el) {
        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }

      const nodes = Array.from(document.querySelectorAll('*')).map(el => {
        const visible = isVisible(el);
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || undefined,
          class: el.className || undefined,
          text: (el.innerText || '').trim() || undefined,
          name: el.getAttribute('name') || undefined,
          aria: el.getAttribute('aria-label') || undefined,
          role: el.getAttribute('role') || undefined,
          placeholder: el.getAttribute('placeholder') || undefined,
          testid: el.getAttribute('data-testid') || undefined,
          visible
        };
      });

      // Filter: prefer visible or those carrying useful attributes
      const useful = nodes.filter(n => 
        ${includeHidden ? "true" : "n.visible"} ||
        n.aria || n.role || n.name || n.placeholder || n.testid || n.id || n.text
      );

      // Trim noise and limit size
      return useful.slice(0, ${maxNodes});
    `) as () => DomNode[]
    );

    return result;
}
