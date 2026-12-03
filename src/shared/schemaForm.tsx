// 基于插件 configSchema 的自动配置表单组件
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
    <div className="space-y-3 text-xs">
      {Object.entries(schema).map(([key, field]) => {
        const fallbackValue =
          field.type === "select"
            ? (field.default ?? field.options?.[0]?.value ?? "")
            : (field.default ?? "");
        const val = value[key] ?? fallbackValue;
        const id = `schema-${key}`;

        return (
          <label key={key} htmlFor={id} className="block space-y-1">
            <span className="font-medium text-[var(--td-text-primary)]">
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
        className="td-switch ml-2 align-middle"
      />
    );
  }

  if (field.type === "select") {
    const options = field.options ?? [];
    return (
      <select
        id={id}
        value={String(val)}
        required={field.required}
        onChange={(e) =>
          onChange({
            ...currentValue,
            [key]: e.target.value,
          })
        }
        className="w-full rounded-lg px-2.5 py-1.5 border border-black/10 bg-white/70"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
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
      className="w-full rounded-lg px-2.5 py-1.5 border border-black/10 bg-white/70"
    />
  );
}
