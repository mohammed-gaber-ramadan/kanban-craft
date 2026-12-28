// A button to choose a file, and a place to drop one.
import { useRef, useState, type DragEvent } from "react";
import { FileUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function FileDrop({ accept, label, hint, onFile, testId }: { accept: string; label: string; hint: string; onFile: (file: File) => void; testId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drag = (on: boolean) => (e: DragEvent) => {
    e.preventDefault();
    setOver(on);
  };
  return (
    <div
      className={cn("grid justify-items-center gap-2 rounded-lg border border-dashed p-6 text-center", over && "border-primary bg-primary/5")}
      onDragOver={drag(true)}
      onDragLeave={drag(false)}
      onDrop={(e) => {
        drag(false)(e);
        const file = e.dataTransfer.files[0];
        if (file) onFile(file);
      }}
    >
      <input
        ref={input}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
        data-testid={testId}
      />
      <Button type="button" className="h-10" onClick={() => input.current?.click()} data-testid={`${testId}-choose`}>
        <FileUpIcon aria-hidden="true" />
        {label}
      </Button>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
