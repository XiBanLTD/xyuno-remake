import { createApp } from 'vue';
import App from './App.vue';
import './styles/base.css';
import './styles/personal.css';
import './styles/prototype-alignment.css';
import './styles/ui-consistency.css';
import '../../../packages/web-shared/src/styles/conversation-host.css';
import './styles/feedback.css';
import './styles/mobile-web.css';
import './styles/overlay-glass.css';
import './styles/conversation-overlays.css';
import './styles/authoring-overlays.css';
import { formValidation } from './services/form-validation';
export const mountPlayer = () => createApp(App).directive('validate', formValidation).mount('#app');

// Reuse the already loaded Vue runtime for Android lifecycle observers.
export { watchEffect } from 'vue';
