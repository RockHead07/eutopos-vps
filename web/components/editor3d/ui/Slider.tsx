import { Slider as SliderPrimitive } from "radix-ui";

export function Slider({ label, value, displayValue, min, max, disabled, onChange }: {
  label: string;
  value: number;
  displayValue: string;
  min: number;
  max: number;
  disabled: boolean;
  onChange(value: number): void;
}) {
  return (
    <div className="editor-slider-field">
      <span>{label}</span>
      <SliderPrimitive.Root className="editor-slider" min={min} max={max > min ? max : min + 0.01} step={0.01}
        value={[value]} disabled={disabled || min >= max} onValueChange={([next]) => onChange(next)}>
        <SliderPrimitive.Track className="editor-slider-track">
          <SliderPrimitive.Range className="editor-slider-range" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb className="editor-slider-thumb" aria-label={label} aria-valuetext={displayValue} />
      </SliderPrimitive.Root>
      <output>{displayValue}</output>
    </div>
  );
}
