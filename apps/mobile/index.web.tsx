/**
 * Browser entry (`npm run web`). Development only: the Android app starts from
 * index.js and never bundles this file.
 */
import { AppRegistry } from 'react-native-web';
import ioniconsUrl from '@react-native-vector-icons/ionicons/fonts/Ionicons.ttf?url';
import App from './src/app/App';

const fontStyle = document.createElement('style');
fontStyle.textContent = `@font-face { font-family: 'Ionicons'; src: url(${ioniconsUrl}) format('truetype'); }`;
document.head.appendChild(fontStyle);

AppRegistry.registerComponent('Sinc', () => App);
AppRegistry.runApplication('Sinc', { rootTag: document.getElementById('root') });
