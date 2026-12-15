import { Platform, Switch, type SwitchProps } from 'react-native';
import { colors } from '../theme/tokens';

/**
 * The app's on/off switch, with a white knob in both states.
 *
 * On the website (react-native-web) the knob is drawn with the web-only
 * `activeThumbColor` while the switch is on, and `thumbColor` is ignored
 * there; its default for that state is teal (`#009688`), which is why every
 * toggle showed a green knob on the web build while the phone builds showed
 * white. The native Switch has no `activeThumbColor` and already uses
 * `thumbColor`, so the web prop is passed only on the web.
 */
type WebSwitchProps = { activeThumbColor?: string };

const webKnob: WebSwitchProps = Platform.OS === 'web' ? { activeThumbColor: colors.white } : {};

export function ToggleSwitch(props: SwitchProps) {
  return <Switch thumbColor={colors.white} {...props} {...webKnob} />;
}
