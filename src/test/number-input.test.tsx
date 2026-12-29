// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { NumberInput } from "@/components/NumberInput";

function Harness({ initial, fallback, min }: { initial: number; fallback?: number; min?: number }) {
  const [value, setValue] = useState<number>(initial);
  return (
    <>
      <NumberInput
        aria-label="amount"
        value={value}
        {...(min === undefined ? {} : { min })}
        {...(fallback === undefined ? {} : { fallback })}
        onValueChange={setValue}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

describe("NumberInput", () => {
  it("lets people delete the last digit without the old number coming back", () => {
    render(<Harness initial={5} min={1} fallback={1} />);
    const box = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "" } });
    expect(box.value).toBe("");
    fireEvent.change(box, { target: { value: "20" } });
    expect(box.value).toBe("20");
    expect(screen.getByTestId("value").textContent).toBe("20");
  });

  it("applies the minimum and fallback only when the box is left", () => {
    render(<Harness initial={5} min={3} fallback={3} />);
    const box = screen.getByLabelText("amount") as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    expect(box.value).toBe("3");
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "1" } });
    expect(box.value).toBe("1");
    fireEvent.blur(box);
    expect(box.value).toBe("3");
  });

  it("calls onClear when emptied", () => {
    const onClear = vi.fn();
    render(<NumberInput aria-label="x" value={4} onValueChange={() => {}} onClear={onClear} />);
    const box = screen.getByLabelText("x");
    fireEvent.change(box, { target: { value: "" } });
    expect(onClear).toHaveBeenCalled();
  });
});
