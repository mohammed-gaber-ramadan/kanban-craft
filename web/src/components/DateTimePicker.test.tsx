import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/lib/i18n";
import { DatePicker, DateTimePicker } from "./DateTimePicker";

const zone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "Africa/Cairo";
});
afterEach(() => {
  cleanup();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const date = () => screen.getByTestId<HTMLInputElement>("picker-date");
const hour = () => screen.getByTestId<HTMLInputElement>("picker-time");
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const save = () => fireEvent.click(screen.getByTestId("picker-save"));

function moment(props: Partial<Parameters<typeof DateTimePicker>[0]> = {}) {
  const onSave = vi.fn(async () => true);
  const onDone = vi.fn();
  render(<DateTimePicker value={null} clearLabel="Remove date" onSave={onSave} onDone={onDone} {...props} />);
  return { onSave, onDone };
}

describe("choosing a moment", () => {
  it("saves the local day and time as UTC", async () => {
    const { onSave, onDone } = moment({ defaultTime: "09:00" });
    type(date(), "Jun 15, 2030");
    type(hour(), "16:45");
    save();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith("2030-06-15T13:45:00.000Z", true);
  });

  it("shows a stored moment in this time zone and saves nothing when untouched", async () => {
    const { onSave, onDone } = moment({ value: "2030-06-15T13:45:12.000Z" });
    expect(date()).toHaveValue("Jun 15, 2030");
    expect(hour()).toHaveValue("4");
    expect(screen.getByTestId("picker-time-minute")).toHaveValue("45");
    expect(screen.getByTestId("picker-time-pm")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Africa\/Cairo/)).toBeInTheDocument();
    save();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps a start that is only a day a day until a time is given", async () => {
    const day = moment({ value: "2030-06-15T00:00:00.000Z", wholeDay: true });
    expect(hour()).toHaveValue("");
    fireEvent.click(document.querySelector('[data-day="2030-06-20"]')!);
    save();
    await waitFor(() => expect(day.onSave).toHaveBeenCalledWith("2030-06-19T21:00:00.000Z", false));
    cleanup();
    const timed = moment({ value: "2030-06-15T00:00:00.000Z", wholeDay: true });
    type(hour(), "10:20");
    save();
    await waitFor(() => expect(timed.onSave).toHaveBeenCalledWith("2030-06-15T07:20:00.000Z", true));
  });

  it("says what is wrong and keeps the choice", async () => {
    const { onSave, onDone } = moment({ defaultTime: "", check: () => "Too late." });
    save();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a day first.");
    type(date(), "someday");
    save();
    expect(screen.getByRole("alert")).toHaveTextContent("This isn’t a date.");
    expect(date()).toHaveAttribute("aria-invalid", "true");
    type(date(), "2030-06-15");
    save();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a time too.");
    type(hour(), "9:00");
    save();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too late."));
    expect(date()).toHaveValue("2030-06-15");
    expect(onSave).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("clears, cancels, and goes to today", async () => {
    const { onSave, onDone } = moment({ value: "2030-06-15T13:45:00.000Z" });
    fireEvent.click(screen.getByTestId("picker-today"));
    const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", dateStyle: "short" }).format(new Date());
    expect(date()).toHaveAttribute("data-value", now);
    fireEvent.click(screen.getByTestId("picker-cancel"));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("picker-clear"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null, false));
  });
});

describe("the month", () => {
  it("opens on the chosen day and is one stop for the Tab key", () => {
    moment({ value: "2030-06-15T13:45:00.000Z" });
    const grid = screen.getByRole("grid", { name: "June 2030" });
    const day = within(grid).getByRole("button", { name: "Saturday, June 15, 2030" });
    expect(day).toHaveFocus();
    expect(day.closest("td")).toHaveAttribute("aria-selected", "true");
    expect([...grid.querySelectorAll("button")].filter((b) => b.tabIndex === 0)).toEqual([day]);
    fireEvent.keyDown(day, { key: "PageDown", shiftKey: true });
    expect(document.activeElement).toHaveAttribute("data-day", "2031-06-15");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toHaveAttribute("data-day", "2031-06-09");
  });
});

describe("the time by keyboard", () => {
  it("steps, wraps around, and can be typed as a whole", () => {
    moment({ value: "2030-06-15T20:59:00.000Z" });
    const group = screen.getByRole("group", { name: "Time" });
    expect(group).toHaveAttribute("data-value", "23:59");
    fireEvent.keyDown(screen.getByRole("spinbutton", { name: "Minute" }), { key: "ArrowUp" });
    expect(group).toHaveAttribute("data-value", "23:00");
    fireEvent.keyDown(screen.getByRole("spinbutton", { name: "Hour" }), { key: "ArrowUp" });
    expect(group).toHaveAttribute("data-value", "00:00");
    expect(screen.getByRole("spinbutton", { name: "Hour" })).toHaveAttribute("aria-valuetext", "12 AM");
    type(hour(), "0815");
    expect(group).toHaveAttribute("data-value", "08:15");
    fireEvent.click(screen.getByTestId("picker-time-pm"));
    expect(group).toHaveAttribute("data-value", "20:15");
  });
});

describe("a plain day", () => {
  it("has no time and no time zone", async () => {
    const onSave = vi.fn();
    const onDone = vi.fn();
    render(<DatePicker value="2030-06-15" clearLabel="Remove date" onSave={onSave} onDone={onDone} />);
    expect(screen.queryByTestId("picker-time")).toBeNull();
    expect(screen.queryByText(/time zone/)).toBeNull();
    type(date(), "16 Jun 2030");
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("2030-06-16"));
    expect(onDone).toHaveBeenCalled();
  });
});
