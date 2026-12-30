import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'in.microworldcomputers.billing',
  appName: 'Microworld Computers',
  webDir: 'dist',
  android: { allowMixedContent: false },
  plugins: {
    CapacitorSQLite: {
      androidIsEncryption: false,
      iosIsEncryption: false,
      iosKeychainPrefix: 'microworld',
      iosBiometric: { biometricAuth: false, biometricTitle: 'Microworld Computers' },
      electronIsEncryption: false,
      electronIsWebEncryption: false,
      macIsEncryption: false,
      macIsWebEncryption: false,
      encrypted: false,
      mode: 'no-encryption',
      version: 1
    }
  }
};
export default config;
