import type { JSX } from "solid-js";
import { t } from "../../localization/localizationProvider";
import { setSettings, settings } from "../../stores/settings";
import { Switch } from "../Control/Switch";
import { SettingsSection } from "./SettingsSection";

export type SettingsMiscSectionProps = {
  onChangeSendErrorReports?: (checked: boolean) => void;
};

export function SettingsMiscSection(
  props: SettingsMiscSectionProps,
): JSX.Element {
  return (
    <SettingsSection title={t("miscSettings")}>
      <Switch
        heading={t("sendErrorReports")}
        description={t("sendErrorReportsDescription")}
        checked={settings.sendErrorReports}
        onChange={(checked) => {
          setSettings("sendErrorReports", checked);
          props.onChangeSendErrorReports?.(checked);
        }}
      />
    </SettingsSection>
  );
}
