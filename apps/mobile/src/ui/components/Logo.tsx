import { Image } from 'react-native';
import logo from '../../assets/logo.png';

/** The app's logo with rounded corners, as on the phone's home screen. */
export function Logo({ size }: { size: number }) {
  return (
    <Image
      source={logo}
      fadeDuration={0}
      accessible={false}
      style={{ width: size, height: size, borderRadius: size * 0.23 }}
    />
  );
}
