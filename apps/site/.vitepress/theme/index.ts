import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import './custom.css';
import LiveDemo from './components/LiveDemo.vue';
import PlaygroundHost from './components/PlaygroundHost.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('LiveDemo', LiveDemo);
    app.component('PlaygroundHost', PlaygroundHost);
  },
} satisfies Theme;
