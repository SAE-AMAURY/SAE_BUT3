import { createRouter, createWebHistory } from 'vue-router';
import HomeView from '../views/HomeView.vue';
import LoginView from '../views/LoginView.vue';
import RegisterView from '../views/RegisterView.vue';
import ArenaView from '../views/ArenaView.vue';
import ClassSelectView from '../views/ClassSelectView.vue';
import MatchView from '../views/MatchView.vue';
import LeaderboardView from '../views/LeaderboardView.vue';
import ComingSoonView from '../views/ComingSoonView.vue';
import { isTokenValid, useAuth } from '../composables/useAuth.js';

const routes = [
  {
    path: '/',
    name: 'Home',
    component: HomeView,
  },
  {
    path: '/arena',
    name: 'Arena',
    component: ArenaView,
    meta: { requiresAuth: true },
  },
  {
    path: '/match/:matchId(\\d+)',
    name: 'Match',
    component: MatchView,
    meta: { requiresAuth: true },
  },
  {
    // Public : le joueur connecté y voit en plus sa position (#104).
    path: '/leaderboard',
    name: 'Leaderboard',
    component: LeaderboardView,
  },
  {
    // Page provisoire, remplacée par la vue des missions (#64).
    path: '/missions',
    name: 'Missions',
    component: ComingSoonView,
    props: {
      title: 'Missions',
      description:
        'Vous y suivrez vos missions et les classes qu’elles débloquent.',
    },
    meta: { requiresAuth: true },
  },
  {
    // Page provisoire, remplacée par la vue profil (#63).
    path: '/profile',
    name: 'Profile',
    component: ComingSoonView,
    props: {
      title: 'Profil',
      description:
        'Vous y retrouverez votre ELO, vos statistiques et l’historique de vos matchs.',
    },
    meta: { requiresAuth: true },
  },
  {
    path: '/classes',
    name: 'Classes',
    component: ClassSelectView,
    meta: { requiresAuth: true },
  },
  {
    path: '/login',
    name: 'Login',
    component: LoginView,
  },
  {
    path: '/register',
    name: 'Register',
    component: RegisterView,
  },
];

// Démo du minuteur (#50) : uniquement en dev, absente du build de production.
if (import.meta.env.DEV) {
  routes.push({
    path: '/dev/minuteur',
    name: 'DevTimer',
    component: () => import('../views/dev/TimerDemoView.vue'),
  });
}

const router = createRouter({
  history: createWebHistory(),
  routes,
});

// Garde de navigation : Bloque l'accès aux pages internes si le jeton est absent ou expiré
router.beforeEach((to, from, next) => {
  const token = localStorage.getItem('codearena_token');
  const hasValidToken = isTokenValid(token);

  if (to.meta.requiresAuth && !hasValidToken) {
    const { logout } = useAuth();
    logout();
    next({ name: 'Login', query: { redirect: to.fullPath } });
  } else if ((to.name === 'Login' || to.name === 'Register') && hasValidToken) {
    // Si l'utilisateur est déjà connecté avec un jeton valide, rediriger vers l'arène
    next({ name: 'Arena' });
  } else {
    next();
  }
});

export default router;
