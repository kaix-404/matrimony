import type { ReactNode } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { colors, layout } from '../theme/tokens';

/**
 * Constrains the app to a phone-width canvas and centres it on wider viewports.
 *
 * The design targets a 390-412px column; on tablets and web `maxWidth` keeps the
 * layout from stretching, while `flex: 1` still fills the height.
 *
 * The status bar icons follow the canvas: dark on the light screens, and light
 * only where a dark or coral surface sits behind them (the welcome hero). Without
 * this, Android 15 edge-to-edge leaves the icons white on the white canvas.
 */
export function AppShell({
  children,
  statusBarStyle = 'dark',
}: {
  children: ReactNode;
  statusBarStyle?: 'dark' | 'light';
}) {
  return (
    <View style={styles.root}>
      <StatusBar barStyle={statusBarStyle === 'light' ? 'light-content' : 'dark-content'} />
      <View style={styles.canvas}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.surface,
    alignItems: 'center',
    overflow: 'hidden',
  },
  canvas: {
    flex: 1,
    width: '100%',
    maxWidth: layout.maxWidth,
    backgroundColor: colors.background,
  },
});
