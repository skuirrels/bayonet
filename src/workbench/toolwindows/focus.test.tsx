import { act, render, screen } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerToolWindow } from "../contributions";
import { resetToolWindowLayout, showToolWindow } from "./store";
import { ToolWindowLayout } from "./ToolWindows";

/** A tree first, then a field that focuses itself as it shows, like the Commit window on ⌘K. */
function SelfFocusing() {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <>
      <div role="tree" aria-label="Changes" tabIndex={0} />
      <textarea ref={ref} aria-label="Commit message" />
    </>
  );
}

const Plain = () => <div role="tree" aria-label="Items" tabIndex={0} />;

let disposers: Array<() => void> = [];

beforeEach(() => {
  resetToolWindowLayout();
  disposers = [
    registerToolWindow({
      id: "selfFocusing",
      title: "Commit",
      icon: "file",
      anchor: "left",
      requiresProject: false,
      component: SelfFocusing,
    }),
    registerToolWindow({
      id: "plain",
      title: "Plain",
      icon: "file",
      anchor: "bottom",
      requiresProject: false,
      component: Plain,
    }),
  ];
});

afterEach(() => disposers.forEach((d) => d()));

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

it("activation keeps the field the content focused itself", async () => {
  render(<ToolWindowLayout editor={null} />);
  act(() => showToolWindow("selfFocusing", true));
  await nextFrame();
  expect(screen.getByRole("textbox", { name: "Commit message" })).toHaveFocus();
});

it("activation focuses the content when nothing in it has focus", async () => {
  render(<ToolWindowLayout editor={null} />);
  act(() => showToolWindow("plain", true));
  await nextFrame();
  expect(screen.getByRole("tree", { name: "Items" })).toHaveFocus();
});
