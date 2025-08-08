# Playwright Selector and Assertion Rules

## Selector priority (highest to lowest)

1) `getByRole(role, { name })` when a semantic role exists and an accessible name is available.
2) `getByLabel(text)` for input/select/textarea with a visible label.
3) `getByPlaceholder(text)` for inputs with meaningful placeholder.
4) `getByText(text, { exact: false })` for visible, unique actionable text.
5) `locator('[data-testid="..."]')` when stable test IDs exist.
6) `locator('#id')` or `locator('[name="..."]')` if stable and unique.
7) Avoid XPath and brittle CSS. Use only as a last resort.

## General guidance

- Prefer accessible selectors (role/name/label) over CSS classes or XPath.
- Do not return multiple options; select the single best approach.
- Prefer visible, enabled elements.
- If multiple elements match the same text, prefer buttons/links first.
- For text, case-insensitive matching is acceptable; do not overfit punctuation.

## Assertions (if asked to verify)

- Visibility: `expect(locator).toBeVisible()`
- Exact text: `expect(locator).toHaveText('...')`
- Partial text: prefer `toContainText` at the container/scoped locator.
- Attribute: `expect(locator).toHaveAttribute('href', '/path')`
- URL: `expect(page).toHaveURL(/pattern/)`
- Avoid `waitForTimeout`; rely on Playwright’s auto-wait + `expect(..., { timeout })` as needed.
