import { ChevronDown, Settings2, ShieldCheck } from "lucide-react";
import type { ApprovalMode, ChatProfile, Effort, Model } from "../shared/types.ts";

const approvalDescriptions: Record<ApprovalMode, string> = {
  ask: "Ask you before actions that need approval.",
  auto: "Automatically review approval requests while keeping workspace permissions.",
  full: "Unrestricted access to files and the network.",
  "read-only": "Read files in a read-only sandbox.",
};

export default function ModelFields(
  { models, profile, onChange, id, disabled = false, approvalModesEnabled = false }: {
    models: Model[];
    profile: ChatProfile;
    onChange: (profile: ChatProfile) => void;
    id: string;
    disabled?: boolean;
    approvalModesEnabled?: boolean;
  },
) {
  const selected = models.find((m) => m.model === profile.model || m.id === profile.model);
  const defaultModel = selected || models.find((m) => m.isDefault) || models[0];
  const efforts = defaultModel?.supportedReasoningEfforts || [];
  return (
    <div className="model-fields">
      <label className="model-choice">
        <Settings2 size={12} />
        <select
          data-testid={`model-select-${id}`}
          aria-label={`Model for ${id}`}
          disabled={disabled}
          value={profile.model || ""}
          onChange={(e) => {
            const model = models.find((m) => m.model === e.target.value);
            onChange({
              ...profile,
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
      <label className="effort-choice">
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
      {approvalModesEnabled && <span className="model-divider" />}
      {approvalModesEnabled && (
        <label className="approval-choice">
          <ShieldCheck size={12} />
          <select
            data-testid={`approval-select-${id}`}
            aria-label={`Approval mode for ${id}`}
            title={profile.approvalMode
              ? approvalDescriptions[profile.approvalMode]
              : "Keep this chat’s existing permissions until you choose a mode."}
            disabled={disabled}
            value={profile.approvalMode || ""}
            onChange={(e) => onChange({ ...profile, approvalMode: e.target.value as ApprovalMode })}
          >
            {!profile.approvalMode && <option value="" disabled>Existing permissions</option>}
            <option value="ask">Ask for approval</option>
            <option value="auto">Approve for me</option>
            <option value="full">Full access</option>
            <option value="read-only">Read only</option>
          </select>
          <ChevronDown size={10} />
        </label>
      )}
    </div>
  );
}
