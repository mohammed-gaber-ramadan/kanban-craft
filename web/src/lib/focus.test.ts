import { afterEach, describe, expect, it } from "vitest";
import { unlessMoved } from "./focus";

afterEach(() => (document.body.innerHTML = ""));

describe("unlessMoved", () => {
  const back = () => true;
  const decide = () => (unlessMoved(back) as () => boolean)();
  const focus = (html: string) => {
    document.body.innerHTML = html;
    document.querySelector<HTMLElement>("#x")!.focus();
  };

  it("goes back when nothing, or something in a panel, has the keyboard", () => {
    expect(decide()).toBe(true);
    focus('<div data-slot="popover-content"><button id="x"></button></div>');
    expect(decide()).toBe(true);
    // The card panel itself can hold focus after a click on empty space.
    focus('<div data-slot="sheet-content" id="x" tabindex="-1"></div>');
    expect(decide()).toBe(true);
  });

  it("leaves the keyboard where the person already went", () => {
    focus('<textarea id="x"></textarea>');
    expect(decide()).toBe(false);
  });

  it("passes other values on", () => {
    expect(unlessMoved(undefined)).toBeUndefined();
    expect(unlessMoved(true)).toBe(true);
  });
});
