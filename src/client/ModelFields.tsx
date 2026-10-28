import { ChevronDown, Settings2 } from "lucide-react";
import type { ChatProfile, Effort, Model } from "../shared/types.ts";

export default function ModelFields(
  { models, profile, onChange, id, disabled = false }: {
    models: Model[];
    profile: ChatProfile;
    onChange: (profile: ChatProfile) => void;
    id: string;
    disabled?: boolean;
  },
) {
  const selected = models.find((m) => m.model === profile.model || m.id === profile.model);
  const defaultModel = selected || models.find((m) => m.isDefault) || models[0];
  const efforts = defaultModel?.supportedReasoningEfforts || [];
  return (
    <div className="model-fields">
      <label>
        <Settings2 size={12} />
        <select
          data-testid={`model-select-${id}`}
          aria-label={`Model for ${id}`}
          disabled={disabled}
          value={profile.model || ""}
          onChange={(e) => {
            const model = models.find((m) => m.model === e.target.value);
            onChange({
              model: e.target.value || null,
              effort: model?.supportedReasoningEfforts.some((r) =>
                  r.reasoningEffort === profile.effort
                )
                ? profile.effort
                : model?.defaultReasoningEffort || null,
            });
          }}
        >
          <option value="">
            {models.find((m) => m.isDefault)?.displayName || "Default model"}
          </option>
          {profile.model && !selected && <option value={profile.model}>{profile.model}</option>}
          {models.filter((m) => m.model !== "").map((m) => (
            <option key={m.id} value={m.model}>{m.displayName}</option>
          ))}
        </select>
        <ChevronDown size={10} />
      </label>
      <span className="model-divider" />
      <label>
        <span className="thinking-symbol">✳</span>
        <select
          data-testid={`effort-select-${id}`}
          aria-label={`Thinking level for ${id}`}
          disabled={disabled}
          value={profile.effort || ""}
          onChange={(e) =>
            onChange({ ...profile, effort: (e.target.value || null) as Effort | null })}
        >
          <option value="">
            {defaultModel?.defaultReasoningEffort
              ? `${defaultModel.defaultReasoningEffort} thinking`
              : "Default thinking"}
          </option>
          {profile.effort && !efforts.some((e) => e.reasoningEffort === profile.effort) && (
            <option value={profile.effort}>{profile.effort}</option>
          )}
          {efforts.map((r) => (
            <option key={r.reasoningEffort} value={r.reasoningEffort}>
              {r.reasoningEffort} thinking
            </option>
          ))}
        </select>
        <ChevronDown size={10} />
      </label>
    </div>
  );
}
