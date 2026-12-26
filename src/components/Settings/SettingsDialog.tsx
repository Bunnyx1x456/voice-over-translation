import type { JSX } from "solid-js";
import { t } from "../../localization/localizationProvider";
import { AboutSection } from "../About/AboutSection";
import { Dialog, type DialogProps } from "../Dialog/Dialog";
import {
  SettingsAppearanceSection,
  type SettingsAppearanceSectionProps,
} from "./SettingsAppearanceSection";
import { SettingsFooter, type SettingsFooterProps } from "./SettingsFooter";
import {
  SettingsHotkeySection,
  type SettingsHotkeySectionProps,
} from "./SettingsHotkeySection";
import {
  SettingsMiscSection,
  type SettingsMiscSectionProps,
} from "./SettingsMiscSection";
import { SettingsSection } from "./SettingsSection";
import {
  SettingsSubtitlesSection,
  type SettingsSubtitlesSectionProps,
} from "./SettingsSubtitlesSection";
import {
  SettingsTranslationSection,
  type SettingsTranslationSectionProps,
} from "./SettingsTranslationSection";

export type SettingsDialogProps = {
  translation?: SettingsTranslationSectionProps;
  hotkeys?: SettingsHotkeySectionProps;
  subtitles?: SettingsSubtitlesSectionProps;
  appearance?: SettingsAppearanceSectionProps;
  misc?: SettingsMiscSectionProps;
  footer?: SettingsFooterProps;
  isOpen: boolean;
  ref?: DialogProps["ref"];
  onClose: () => void;
};

export function SettingsDialog(props: SettingsDialogProps): JSX.Element {
  return (
    <Dialog
      ref={props.ref}
      isOpen={props.isOpen}
      onClose={props.onClose}
      title={t("VOTSettings")}
      footer={<SettingsFooter {...props.footer} />}
    >
      <SettingsTranslationSection {...props.translation} />
      <SettingsHotkeySection {...props.hotkeys} />
      <SettingsSubtitlesSection {...props.subtitles} />
      <SettingsMiscSection {...props.misc} />
      <SettingsAppearanceSection {...props.appearance} />
      <SettingsSection title={t("aboutExtension")} lazy>
        <AboutSection />
      </SettingsSection>
    </Dialog>
  );
}
