/** react-native-keychain for the browser build: no biometrics, nothing stored. */
export const ACCESS_CONTROL = { BIOMETRY_CURRENT_SET: 'BiometryCurrentSet' };
export const ACCESSIBLE = {
  WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 'AccessibleWhenPasscodeSetThisDeviceOnly',
};
export const getSupportedBiometryType = async () => null;
export const setGenericPassword = async () => false;
export const hasGenericPassword = async () => false;
export const getGenericPassword = async () => false;
export const resetGenericPassword = async () => true;
