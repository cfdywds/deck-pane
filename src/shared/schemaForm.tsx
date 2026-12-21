// 基于插件 configSchema 的自动配置表单组件
import { useEffect, useRef, useState } from "react";
import type { SchemaField } from "./types";

interface Props {
  schema: Record<string, SchemaField>;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}

/**
 * 根据插件声明的 SchemaField 描述动态渲染 string / number / boolean / select 配置控件
 */
export function SchemaForm({ schema, value, onChange }: Props) {
  return (
    <div className="space-y-2.5 text-xs">
      {Object.entries(schema).map(([key, field]) => {
        const fallbackValue =
          field.type === "select"
            ? (field.default ?? field.options?.[0]?.value ?? "")
            : (field.default ?? "");
        const val = value[key] ?? fallbackValue;
        const id = `schema-${key}`;

        if (field.type === "boolean") {
          return (
            <label
              key={key}
              htmlFor={id}
              className="flex items-center justify-between gap-3 py-0.5 cursor-pointer select-none"
            >
              <span className="font-medium text-[var(--td-text-primary)]">
                {field.title}
              </span>
              {renderSchemaInput(id, key, field, val, value, onChange)}
            </label>
          );
        }

        return (
          <label key={key} htmlFor={id} className="block space-y-1.5">
            <span className="block text-[0.6875rem] font-medium text-[var(--td-text-muted)]">
              {field.title}
            </span>
            {renderSchemaInput(id, key, field, val, value, onChange)}
          </label>
        );
      })}
    </div>
  );
}

/** 按字段类型渲染对应表单输入控件 */
function renderSchemaInput(
  id: string,
  key: string,
  field: SchemaField,
  val: unknown,
  currentValue: Record<string, unknown>,
  onChange: (next: Record<string, unknown>) => void,
) {
  if (field.type === "boolean") {
    return (
      <input
        id={id}
        type="checkbox"
        checked={Boolean(val)}
        onChange={(e) =>
          onChange({
            ...currentValue,
            [key]: e.target.checked,
          })
        }
        className="td-switch"
      />
    );
  }

  if (field.type === "select") {
    return (
      <SchemaSelect
        id={id}
        field={field}
        value={String(val)}
        currentValue={currentValue}
        fieldKey={key}
        onChange={onChange}
      />
    );
  }

  return (
    <input
      id={id}
      type={field.type === "number" ? "number" : "text"}
      value={String(val)}
      required={field.required}
      onChange={(e) => {
        if (field.type === "number") {
          const parsed = e.target.value === "" ? 0 : Number(e.target.value);
          const nextNum = Number.isFinite(parsed) ? parsed : 0;
          onChange({
            ...currentValue,
            [key]: nextNum,
          });
          return;
        }
        onChange({
          ...currentValue,
          [key]: e.target.value,
        });
      }}
      className="w-full rounded-xl px-2.5 py-1.5 text-xs border td-border-soft td-input-surface text-[var(--td-text-primary)] outline-none focus:ring-2 focus:ring-[var(--td-accent)]"
    />
  );
}

/**
 * Schema 下拉选择：刻意不使用原生 <select>。
 * 原生下拉弹层是独立系统窗口，在桌面穿透窗口 + 非模态设置浮层里会触发 window blur /
 * 原生外部点击广播，导致设置浮层在选值的瞬间被收起、本次修改丢失。
 * 这里用 DOM 内联展开的 listbox 选项，点击始终落在浮层容器内，选择后立即回调并可正常持久化。
 */
function SchemaSelect({
  id,
  field,
  value,
  currentValue,
  fieldKey,
  onChange,
}: {
  id: string;
  field: SchemaField;
  value: string;
  currentValue: Record<string, unknown>;
  fieldKey: string;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const options = field.options ?? [];
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectedLabel =
    options.find((opt) => String(opt.value) === value)?.label ?? value;

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={field.title}
        aria-required={field.required || undefined}
        onClick={() => setOpen((prev) => !prev)}
        className="w-full rounded-xl px-2.5 py-1.5 text-left text-xs border td-border-soft td-input-surface text-[var(--td-text-primary)] outline-none focus:ring-2 focus:ring-[var(--td-accent)] flex items-center justify-between gap-2 cursor-pointer"
      >
        <span className="truncate">{selectedLabel}</span>
        <span aria-hidden className="shrink-0 text-[0.5rem] opacity-70">
          ▾
        </span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={field.title}
          className="mt-1 w-full max-h-[180px] overflow-y-auto rounded-xl border td-border-soft td-surface-item p-1 space-y-0.5"
        >
          {options.map((opt) => {
            const selected = String(opt.value) === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  setOpen(false);
                  if (!selected) {
                    onChange({
                      ...currentValue,
                      [fieldKey]: opt.value,
                    });
                  }
                }}
                className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                  selected
                    ? "bg-[var(--td-accent)] text-[var(--td-on-accent)]"
                    : "td-surface-hover text-[var(--td-text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
