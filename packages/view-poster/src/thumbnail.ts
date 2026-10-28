import { connectView } from '@unidocs/view-client';
import { createPosterView } from './view.js';
import './styles.css';
import './studio.css';
connectView(createPosterView(true));
