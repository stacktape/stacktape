import { Routes } from '@angular/router';
import { AboutPage } from './about-page';
import { HomePage } from './home-page';

export const routes: Routes = [
  { path: '', component: HomePage, title: 'Angular on AWS' },
  { path: 'about', component: AboutPage, title: 'About' },
];
