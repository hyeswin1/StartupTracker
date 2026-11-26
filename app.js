/**
 * StartupTracker - Modular Single Page Application Logic
 * Powered by Supabase PostgreSQL, Auth & Realtime
 */

// Global State
let supabaseClient = null;
let currentUser = null;
let currentProfile = null;
let allIdeas = [];
let currentIdeaId = null;
let activeView = 'overview'; // 'overview' | 'dossier' | 'matrix'
let activeDossierTab = 'c-problem';
let activeModalTab = 'm-general';
let realtimeSubscription = null;

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', async () => {
  initIcons();
  initSupabase();
  setupEventListeners();
});

function initIcons() {
  if (window.lucide) {
    window.lucide.createIcons();
  }
}

// Initialize Supabase Client
function initSupabase() {
  if (!window.SUPABASE_CONFIG || !window.SUPABASE_CONFIG.url || !window.SUPABASE_CONFIG.anonKey) {
    showToast('Missing Supabase configuration in config.js', 'error');
    return;
  }

  try {
    supabaseClient = window.supabase.createClient(
      window.SUPABASE_CONFIG.url,
      window.SUPABASE_CONFIG.anonKey
    );

    // Listen to Auth State Changes
    supabaseClient.auth.onAuthStateChange(async (event, session) => {
      if (session && session.user) {
        currentUser = session.user;
        await loadUserProfile();
        showAppShell();
        await fetchWorkspaceData();
        setupRealtimeSync();
      } else {
        currentUser = null;
        currentProfile = null;
        allIdeas = [];
        showAuthScreen();
        if (realtimeSubscription) {
          supabaseClient.removeChannel(realtimeSubscription);
          realtimeSubscription = null;
        }
      }
    });

  } catch (err) {
    console.error('Supabase initialization error:', err);
    showToast('Failed to connect to Supabase: ' + err.message, 'error');
  }
}

// User Profile Loader
async function loadUserProfile() {
  if (!currentUser) return;
  try {
    const { data, error } = await supabaseClient
      .from('profiles')
      .select('*')
      .eq('id', currentUser.id)
      .single();

    if (error && error.code !== 'PGRST116') {
      console.warn('Profile fetch note:', error);
    }

    if (data) {
      currentProfile = data;
    } else {
      // Fallback profile if trigger hasn't finished
      const fallbackName = currentUser.user_metadata?.full_name || currentUser.email.split('@')[0];
      currentProfile = {
        id: currentUser.id,
        email: currentUser.email,
        full_name: fallbackName,
        avatar_url: ''
      };
      // Try to upsert profile
      await supabaseClient.from('profiles').upsert(currentProfile);
    }

    updateUserMenuUI();
  } catch (e) {
    console.error('Error loading profile:', e);
  }
}

function updateUserMenuUI() {
  if (!currentProfile) return;
  const nameEl = document.getElementById('user-display-name');
  const emailEl = document.getElementById('user-display-email');
  const avatarEl = document.getElementById('user-avatar');

  const displayName = currentProfile.full_name || currentProfile.email.split('@')[0];
  if (nameEl) nameEl.textContent = displayName;
  if (emailEl) emailEl.textContent = currentProfile.email;
  if (avatarEl) {
    const initial = (displayName.charAt(0) || 'U').toUpperCase();
    avatarEl.textContent = initial;
  }
}

// Realtime Synchronization
function setupRealtimeSync() {
  if (realtimeSubscription) {
    supabaseClient.removeChannel(realtimeSubscription);
  }

  realtimeSubscription = supabaseClient
    .channel('startup-tracker-realtime')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'ideas' }, () => {
      fetchWorkspaceData(false);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'evidence_logs' }, () => {
      fetchWorkspaceData(false);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'hypotheses' }, () => {
      fetchWorkspaceData(false);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sprint_logs' }, () => {
      fetchWorkspaceData(false);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'peer_reviews' }, () => {
      fetchWorkspaceData(false);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'idea_competitors' }, () => {
      fetchWorkspaceData(false);
    })
    .subscribe();
}

// Fetch Full Workspace Data
async function fetchWorkspaceData(showLoading = true) {
  if (!supabaseClient || !currentUser) return;

  try {
    const { data, error } = await supabaseClient
      .from('ideas')
      .select(`
        *,
        profiles:user_id (id, full_name, email, avatar_url),
        idea_competitors (*),
        evidence_logs (*),
        hypotheses (*),
        sprint_logs (*),
        peer_reviews (*, profiles:reviewer_id (id, full_name, email))
      `)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching ideas:', error);
      showToast('Error syncing data: ' + error.message, 'error');
      return;
    }

    allIdeas = (data || []).map(idea => enhanceIdeaMetrics(idea));

    // Update active view
    updateDashboardKPIs();
    if (activeView === 'overview') {
      renderOverview();
    } else if (activeView === 'dossier') {
      renderDossier();
    } else if (activeView === 'matrix') {
      renderMatrix();
    }
  } catch (err) {
    console.error('Fetch error:', err);
  }
}

// Compute dynamic completeness, weighted scores, and stats
function enhanceIdeaMetrics(idea) {
  const competitors = idea.idea_competitors || [];
  const evidence = idea.evidence_logs || [];
  const hypotheses = idea.hypotheses || [];
  const sprints = (idea.sprint_logs || []).sort((a, b) => new Date(b.week_start) - new Date(a.week_start));
  const reviews = idea.peer_reviews || [];

  // Customer touchpoints count
  const touchpointsCount = evidence.length;
  const commitmentSignalsCount = evidence.filter(e => e.has_commitment || (e.commitment_signals && e.commitment_signals.trim().length > 0)).length;

  // Hypotheses breakdown
  const validatedCount = hypotheses.filter(h => h.status === 'Validated').length;
  const invalidatedCount = hypotheses.filter(h => h.status === 'Invalidated').length;
  const untestedCount = hypotheses.filter(h => h.status === 'Untested').length;

  // Peer review scores
  let avgDemand = 0;
  let avgMarket = 0;
  let avgEcon = 0;
  let avgFit = 0;
  let avgDefensibility = 0;
  let avgWeightedScore = 0;

  if (reviews.length > 0) {
    reviews.forEach(r => {
      avgDemand += r.score_customer_demand || 0;
      avgMarket += r.score_market_potential || 0;
      avgEcon += r.score_unit_economics || 0;
      avgFit += r.score_team_fit || 0;
      avgDefensibility += r.score_defensibility || 0;
      avgWeightedScore += Number(r.weighted_score || 0);
    });

    avgDemand = Number((avgDemand / reviews.length).toFixed(1));
    avgMarket = Number((avgMarket / reviews.length).toFixed(1));
    avgEcon = Number((avgEcon / reviews.length).toFixed(1));
    avgFit = Number((avgFit / reviews.length).toFixed(1));
    avgDefensibility = Number((avgDefensibility / reviews.length).toFixed(1));
    avgWeightedScore = Number((avgWeightedScore / reviews.length).toFixed(2));
  }

  // Completeness % calculation across all 5 modules + proof of work
  let pointsEarned = 0;
  const totalPoints = 12;

  if (idea.title && idea.tagline) pointsEarned++;
  if (idea.target_user && idea.target_user.trim()) pointsEarned++;
  if (idea.economic_buyer && idea.economic_buyer.trim()) pointsEarned++;
  if (idea.current_alternatives && idea.current_alternatives.trim()) pointsEarned++;
  if (Number(idea.tam) > 0 && Number(idea.som) > 0) pointsEarned++;
  if (idea.why_now && idea.why_now.trim()) pointsEarned++;
  if (idea.moat_types && idea.moat_types.length > 0) pointsEarned++;
  if (competitors.length > 0) pointsEarned++;
  if (Number(idea.arpu) > 0 && Number(idea.gross_margin_pct) !== 0) pointsEarned++;
  if (idea.v1_scope && idea.v1_scope.trim()) pointsEarned++;
  if (touchpointsCount >= 1) pointsEarned++;
  if (hypotheses.length >= 1) pointsEarned++;

  const completenessPct = Math.min(100, Math.round((pointsEarned / totalPoints) * 100));

  // Unit economics LTV:CAC ratio
  const ltv = Number(idea.ltv) || 0;
  const cac = Number(idea.cac) || 0;
  const ltvCacRatio = cac > 0 ? Number((ltv / cac).toFixed(1)) : 0;

  return {
    ...idea,
    competitors,
    evidence,
    hypotheses,
    sprints,
    reviews,
    touchpointsCount,
    commitmentSignalsCount,
    validatedCount,
    invalidatedCount,
    untestedCount,
    avgDemand,
    avgMarket,
    avgEcon,
    avgFit,
    avgDefensibility,
    avgWeightedScore,
    completenessPct,
    ltvCacRatio
  };
}

// Update Top Metric KPIs
function updateDashboardKPIs() {
  const totalIdeasEl = document.getElementById('stat-total-ideas');
  const touchpointsEl = document.getElementById('stat-total-touchpoints');
  const validatedEl = document.getElementById('stat-validated-assumptions');
  const assumptionsSubEl = document.getElementById('stat-assumptions-sub');
  const commitmentsEl = document.getElementById('stat-commitment-signals');

  const totalIdeas = allIdeas.length;
  let totalTouchpoints = 0;
  let totalValidated = 0;
  let totalInvalidated = 0;
  let totalUntested = 0;
  let totalCommitments = 0;

  allIdeas.forEach(idea => {
    totalTouchpoints += idea.touchpointsCount;
    totalValidated += idea.validatedCount;
    totalInvalidated += idea.invalidatedCount;
    totalUntested += idea.untestedCount;
    totalCommitments += idea.commitmentSignalsCount;
  });

  if (totalIdeasEl) totalIdeasEl.textContent = totalIdeas;
  if (touchpointsEl) touchpointsEl.textContent = totalTouchpoints;
  if (validatedEl) validatedEl.textContent = totalValidated;
  if (assumptionsSubEl) {
    assumptionsSubEl.textContent = `${totalInvalidated} invalidated, ${totalUntested} pending`;
  }
  if (commitmentsEl) commitmentsEl.textContent = totalCommitments;
}

// ==========================================
// 1. RENDER OVERVIEW (DASHBOARD GRID)
// ==========================================
function renderOverview() {
  const gridEl = document.getElementById('ideas-grid');
  const emptyStateEl = document.getElementById('ideas-empty-state');
  if (!gridEl) return;

  const searchVal = (document.getElementById('overview-search')?.value || '').toLowerCase().trim();
  const filterStatus = document.getElementById('overview-filter-status')?.value || 'ALL';
  const filterPain = document.getElementById('overview-filter-pain')?.value || 'ALL';
  const filterOwner = document.getElementById('overview-filter-owner')?.value || 'ALL';

  const filtered = allIdeas.filter(idea => {
    if (filterStatus !== 'ALL' && idea.status !== filterStatus) return false;
    if (filterPain !== 'ALL' && idea.pain_classification !== filterPain) return false;
    if (filterOwner === 'ME' && idea.user_id !== currentUser?.id) return false;

    if (searchVal) {
      const matchTitle = (idea.title || '').toLowerCase().includes(searchVal);
      const matchTagline = (idea.tagline || '').toLowerCase().includes(searchVal);
      const matchTarget = (idea.target_user || '').toLowerCase().includes(searchVal);
      const matchOwner = (idea.profiles?.full_name || idea.profiles?.email || '').toLowerCase().includes(searchVal);
      if (!matchTitle && !matchTagline && !matchTarget && !matchOwner) return false;
    }
    return true;
  });

  if (allIdeas.length === 0) {
    gridEl.innerHTML = '';
    emptyStateEl?.classList.remove('hidden');
    return;
  }

  emptyStateEl?.classList.add('hidden');

  if (filtered.length === 0) {
    gridEl.innerHTML = `
      <div class="col-span-full py-12 text-center text-slate-400 glass-card rounded-2xl border border-slate-800">
        <i data-lucide="search-x" class="w-8 h-8 mx-auto mb-2 text-slate-500"></i>
        <p class="font-medium text-white">No ideas matching the selected filters</p>
        <p class="text-xs text-slate-500 mt-1">Try clearing your search query or stage filters.</p>
      </div>
    `;
    initIcons();
    return;
  }

  gridEl.innerHTML = filtered.map(idea => {
    const isOwner = idea.user_id === currentUser?.id;
    const ownerName = idea.profiles?.full_name || idea.profiles?.email?.split('@')[0] || 'Team Founder';
    const ownerInitial = (ownerName.charAt(0) || 'F').toUpperCase();
    const isPainkiller = idea.pain_classification === 'Painkiller';

    // Status badge style
    let statusBg = 'bg-slate-800 text-slate-300 border-slate-700';
    if (idea.status === 'Validating') statusBg = 'bg-amber-950/80 text-amber-300 border-amber-800/60';
    if (idea.status === 'Building') statusBg = 'bg-indigo-950/80 text-indigo-300 border-indigo-800/60';
    if (idea.status === 'Launched') statusBg = 'bg-emerald-950/80 text-emerald-300 border-emerald-800/60';

    return `
      <div class="glass-card rounded-2xl p-5 border border-slate-800 hover:border-slate-700 flex flex-col justify-between transition-all duration-200 hover:shadow-xl group">
        <div>
          <!-- Card Header & Stage -->
          <div class="flex items-center justify-between gap-2 mb-3">
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${statusBg}">
              ${escapeHtml(idea.status || 'Ideation')}
            </span>
            <div class="flex items-center gap-1.5">
              <span class="px-2 py-0.5 rounded-md text-[11px] font-medium ${isPainkiller ? 'bg-rose-950/80 text-rose-300 border border-rose-800/40' : 'bg-emerald-950/80 text-emerald-300 border border-emerald-800/40'}">
                ${isPainkiller ? '💊 Painkiller' : '🍊 Vitamin'}
              </span>
              ${isOwner ? '<span class="text-[10px] uppercase font-bold text-brand-400 bg-brand-950 px-1.5 py-0.5 rounded border border-brand-800/40">You</span>' : ''}
            </div>
          </div>

          <!-- Title & Tagline -->
          <h3 onclick="openIdeaDossier('${idea.id}')" class="text-lg font-bold text-white hover:text-brand-400 cursor-pointer transition-colors line-clamp-1">
            ${escapeHtml(idea.title)}
          </h3>
          <p class="text-xs text-slate-400 mt-1 line-clamp-2 leading-relaxed min-h-[32px]">
            ${escapeHtml(idea.tagline || 'No elevator pitch documented yet.')}
          </p>

          <!-- Founder & Completeness -->
          <div class="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
            <div class="flex items-center gap-2">
              <div class="w-6 h-6 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center font-bold text-[10px] text-slate-200">
                ${ownerInitial}
              </div>
              <span class="font-medium text-slate-300 truncate max-w-[110px]">${escapeHtml(ownerName)}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-[11px] font-semibold text-slate-300">${idea.completenessPct}%</span>
              <div class="w-12 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div class="h-full bg-brand-500 rounded-full" style="width: ${idea.completenessPct}%"></div>
              </div>
            </div>
          </div>

          <!-- Live Counters Grid -->
          <div class="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-slate-800/80 text-center">
            <div class="p-2 bg-slate-900/60 rounded-xl border border-slate-800">
              <div class="text-xs font-bold text-emerald-400 flex items-center justify-center gap-1">
                <i data-lucide="phone" class="w-3 h-3"></i>
                <span>${idea.touchpointsCount}</span>
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5">Evidence</div>
            </div>
            <div class="p-2 bg-slate-900/60 rounded-xl border border-slate-800">
              <div class="text-xs font-bold text-indigo-400 flex items-center justify-center gap-1">
                <i data-lucide="check" class="w-3 h-3"></i>
                <span>${idea.validatedCount}</span>
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5">Validated</div>
            </div>
            <div class="p-2 bg-slate-900/60 rounded-xl border border-slate-800">
              <div class="text-xs font-bold text-amber-400 flex items-center justify-center gap-1">
                <i data-lucide="gem" class="w-3 h-3"></i>
                <span>${idea.commitmentSignalsCount}</span>
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5">Signals</div>
            </div>
          </div>
        </div>

        <!-- Card Footer Actions -->
        <div class="mt-5 pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
          <div class="flex items-center gap-1 text-xs">
            <span class="text-amber-400 font-bold flex items-center gap-1">
              <i data-lucide="star" class="w-3.5 h-3.5 fill-amber-400 text-amber-400"></i>
              ${idea.avgWeightedScore > 0 ? idea.avgWeightedScore : '--'}
            </span>
            <span class="text-[10px] text-slate-400">(${idea.reviews.length} ${idea.reviews.length === 1 ? 'review' : 'reviews'})</span>
          </div>

          <div class="flex items-center gap-1.5">
            <button onclick="openReviewModal('${idea.id}')" title="Score Idea" class="p-1.5 text-slate-400 hover:text-amber-400 hover:bg-slate-800 rounded-lg transition-colors">
              <i data-lucide="star" class="w-4 h-4"></i>
            </button>
            <button onclick="openEvidenceModal('${idea.id}')" title="Add Touchpoint" class="p-1.5 text-slate-400 hover:text-emerald-400 hover:bg-slate-800 rounded-lg transition-colors">
              <i data-lucide="user-plus" class="w-4 h-4"></i>
            </button>
            <button onclick="openIdeaDossier('${idea.id}')" class="px-3 py-1 bg-slate-800 hover:bg-brand-600 text-slate-200 hover:text-white rounded-lg text-xs font-medium transition-colors flex items-center gap-1">
              <span>Dossier</span>
              <i data-lucide="arrow-right" class="w-3 h-3"></i>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  initIcons();
}

function filterIdeasGrid() {
  renderOverview();
}

// ==========================================
// 2. RENDER IDEA DOSSIER (DEEP DIVE 5 MODULES)
// ==========================================
function openIdeaDossier(ideaId) {
  currentIdeaId = ideaId;
  navigateTo('dossier');
}

function renderDossier() {
  const container = document.getElementById('dossier-header-container');
  if (!container) return;

  const idea = allIdeas.find(i => i.id === currentIdeaId) || allIdeas[0];
  if (!idea) {
    container.innerHTML = `
      <div class="text-center py-12 text-slate-400">
        <p>No startup idea selected.</p>
        <button onclick="navigateTo('overview')" class="mt-3 px-4 py-2 bg-brand-600 text-white rounded-xl text-xs font-medium">Back to Dashboard</button>
      </div>
    `;
    return;
  }

  currentIdeaId = idea.id;
  const isOwner = idea.user_id === currentUser?.id;
  const ownerName = idea.profiles?.full_name || idea.profiles?.email?.split('@')[0] || 'Team Founder';

  // Render Top Dossier Header
  container.innerHTML = `
    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
      <div>
        <div class="flex items-center gap-2 mb-2">
          <button onclick="navigateTo('overview')" class="text-slate-400 hover:text-white text-xs flex items-center gap-1 transition-colors">
            <i data-lucide="arrow-left" class="w-3.5 h-3.5"></i>
            <span>Overview</span>
          </button>
          <span class="text-slate-600">/</span>
          <span class="text-xs text-brand-400 font-medium">Standardized Research Dossier</span>
        </div>
        <div class="flex items-center gap-3">
          <h1 class="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">${escapeHtml(idea.title)}</h1>
          <span class="px-3 py-1 rounded-full text-xs font-semibold ${idea.pain_classification === 'Painkiller' ? 'bg-rose-950 text-rose-300 border border-rose-800/60' : 'bg-emerald-950 text-emerald-300 border border-emerald-800/60'}">
            ${idea.pain_classification === 'Painkiller' ? '💊 Painkiller' : '🍊 Vitamin'}
          </span>
        </div>
        <p class="text-slate-400 text-sm mt-1.5 max-w-2xl">${escapeHtml(idea.tagline || 'No tagline')}</p>
      </div>

      <!-- Action Buttons -->
      <div class="flex flex-wrap items-center gap-2">
        <select onchange="updateIdeaStage('${idea.id}', this.value)" class="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-medium text-slate-200 focus:ring-2 focus:ring-brand-500">
          <option value="Ideation" ${idea.status === 'Ideation' ? 'selected' : ''}>Ideation</option>
          <option value="Validating" ${idea.status === 'Validating' ? 'selected' : ''}>Validating</option>
          <option value="Building" ${idea.status === 'Building' ? 'selected' : ''}>Building</option>
          <option value="Launched" ${idea.status === 'Launched' ? 'selected' : ''}>Launched</option>
          <option value="Archived" ${idea.status === 'Archived' ? 'selected' : ''}>Archived</option>
        </select>

        <button onclick="openReviewModal('${idea.id}')" class="px-3 py-2 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-600/40 text-amber-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors">
          <i data-lucide="star" class="w-3.5 h-3.5"></i>
          <span>Peer Review</span>
        </button>

        <button onclick="openEvidenceModal('${idea.id}')" class="px-3 py-2 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-600/40 text-emerald-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors">
          <i data-lucide="phone-call" class="w-3.5 h-3.5"></i>
          <span>+ Touchpoint</span>
        </button>

        <button onclick="openSprintModal('${idea.id}')" class="px-3 py-2 bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-600/40 text-indigo-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors">
          <i data-lucide="calendar" class="w-3.5 h-3.5"></i>
          <span>+ Sprint Log</span>
        </button>

        ${isOwner ? `
          <button onclick="openEditIdeaModal('${idea.id}')" class="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors">
            <i data-lucide="edit" class="w-3.5 h-3.5"></i>
            <span>Edit</span>
          </button>
          <button onclick="handleDeleteIdea('${idea.id}')" class="p-2 bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-400 rounded-xl transition-colors" title="Delete Idea">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        ` : ''}
      </div>
    </div>

    <!-- Quick Meta Bar -->
    <div class="pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
      <div class="flex items-center gap-4 text-slate-400">
        <div>Founder: <strong class="text-slate-200">${escapeHtml(ownerName)}</strong></div>
        <div>Weighted Peer Score: <strong class="text-amber-400 font-bold">${idea.avgWeightedScore > 0 ? idea.avgWeightedScore + ' / 10' : 'Unrated'}</strong></div>
        <div>Evidence: <strong class="text-emerald-400">${idea.touchpointsCount} touches (${idea.commitmentSignalsCount} signals)</strong></div>
      </div>
      <div class="flex items-center gap-2">
        <span class="text-slate-400">Section Completeness:</span>
        <div class="w-24 h-2 rounded-full bg-slate-800 overflow-hidden">
          <div class="h-full bg-brand-500 rounded-full" style="width: ${idea.completenessPct}%"></div>
        </div>
        <span class="font-bold text-slate-200">${idea.completenessPct}%</span>
      </div>
    </div>
  `;

  // Render Sub-panes for current idea
  renderPaneProblem(idea);
  renderPaneMarket(idea);
  renderPaneCompetition(idea);
  renderPaneEconomics(idea);
  renderPaneExecution(idea);
  renderPaneEvidence(idea);
  renderPaneSprints(idea);
  renderPaneReviews(idea);

  initIcons();
}

function switchDossierTab(tabId) {
  activeDossierTab = tabId;
  document.querySelectorAll('.dossier-tab-btn').forEach(btn => {
    btn.classList.remove('text-brand-400', 'border-brand-500');
    btn.classList.add('text-slate-400', 'border-transparent');
  });

  const activeBtn = document.getElementById(`dossier-tab-${tabId}`);
  if (activeBtn) {
    activeBtn.classList.add('text-brand-400', 'border-brand-500');
    activeBtn.classList.remove('text-slate-400', 'border-transparent');
  }

  document.querySelectorAll('.dossier-pane').forEach(pane => pane.classList.add('hidden'));
  const activePane = document.getElementById(`pane-${tabId}`);
  if (activePane) activePane.classList.remove('hidden');

  initIcons();
}

// 1. Customer & Problem Pane
function renderPaneProblem(idea) {
  const el = document.getElementById('pane-c-problem');
  if (!el) return;
  el.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
        <div class="flex items-center gap-2 text-indigo-400 font-semibold text-sm">
          <i data-lucide="user" class="w-4 h-4"></i>
          <span>Target User Profile</span>
        </div>
        <p class="text-xs text-slate-400">The person interacting with the product daily:</p>
        <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
          ${idea.target_user ? escapeHtml(idea.target_user) : '<span class="text-slate-500 italic">Not specified yet. Click Edit to document.</span>'}
        </div>
      </div>

      <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
        <div class="flex items-center gap-2 text-brand-400 font-semibold text-sm">
          <i data-lucide="credit-card" class="w-4 h-4"></i>
          <span>Economic Buyer Profile</span>
        </div>
        <p class="text-xs text-slate-400">The person who holds the budget and approves purchase:</p>
        <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
          ${idea.economic_buyer ? escapeHtml(idea.economic_buyer) : '<span class="text-slate-500 italic">Not specified yet. Click Edit to document.</span>'}
        </div>
      </div>
    </div>

    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center gap-2 text-amber-400 font-semibold text-sm">
        <i data-lucide="layers" class="w-4 h-4"></i>
        <span>Current Workarounds & Incumbent Alternatives</span>
      </div>
      <p class="text-xs text-slate-400">How do customers solve this pain today without your product?</p>
      <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
        ${idea.current_alternatives ? escapeHtml(idea.current_alternatives) : '<span class="text-slate-500 italic">No alternative documented yet.</span>'}
      </div>
    </div>

    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center gap-2 text-rose-400 font-semibold text-sm">
        <i data-lucide="anchor" class="w-4 h-4"></i>
        <span>Switching Friction & Customer Inertia</span>
      </div>
      <p class="text-xs text-slate-400">Why is it painful or risky for them to leave their current setup?</p>
      <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
        ${idea.switching_friction ? escapeHtml(idea.switching_friction) : '<span class="text-slate-500 italic">No switching friction notes documented.</span>'}
      </div>
    </div>
  `;
}

// 2. Market & Distribution Pane
function renderPaneMarket(idea) {
  const el = document.getElementById('pane-c-market');
  if (!el) return;

  const urls = (idea.market_catalyst_urls || '').split(',').map(u => u.trim()).filter(Boolean);

  el.innerHTML = `
    <!-- TAM / SAM / SOM Bottom-Up Cards -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div class="glass-card p-5 rounded-2xl border border-slate-800">
        <span class="text-xs uppercase font-semibold text-slate-400">TAM (Total Addressable)</span>
        <div class="text-2xl font-extrabold text-white mt-1">${formatCurrency(idea.tam)}</div>
        <p class="text-[11px] text-slate-500 mt-1">Total global or macro market demand.</p>
      </div>
      <div class="glass-card p-5 rounded-2xl border border-slate-800">
        <span class="text-xs uppercase font-semibold text-brand-400">SAM (Serviceable Addressable)</span>
        <div class="text-2xl font-extrabold text-brand-300 mt-1">${formatCurrency(idea.sam)}</div>
        <p class="text-[11px] text-slate-500 mt-1">Segment reached by your direct business model.</p>
      </div>
      <div class="glass-card p-5 rounded-2xl border border-slate-800 bg-brand-950/20">
        <span class="text-xs uppercase font-semibold text-emerald-400">SOM (Serviceable Obtainable)</span>
        <div class="text-2xl font-extrabold text-emerald-400 mt-1">${formatCurrency(idea.som)}</div>
        <p class="text-[11px] text-slate-500 mt-1">Realistic 1–3 year realistic capture target.</p>
      </div>
    </div>

    <!-- Why Now Catalyst -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center gap-2 text-indigo-400 font-semibold text-sm">
        <i data-lucide="zap" class="w-4 h-4"></i>
        <span>"Why Now?" Market Catalyst</span>
      </div>
      <p class="text-xs text-slate-400">Macro shift, technological breakthrough, or regulation creating this timing window:</p>
      <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
        ${idea.why_now ? escapeHtml(idea.why_now) : '<span class="text-slate-500 italic">No market catalyst provided.</span>'}
      </div>

      ${urls.length > 0 ? `
        <div class="pt-2">
          <span class="text-xs font-semibold text-slate-400">Source References & Research URLs:</span>
          <div class="flex flex-wrap gap-2 mt-1.5">
            ${urls.map(url => `
              <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-lg text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1 transition-colors">
                <i data-lucide="external-link" class="w-3 h-3"></i>
                <span class="truncate max-w-[200px]">${escapeHtml(url)}</span>
              </a>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </div>

    <!-- GTM Acquisition Channels -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center gap-2 text-emerald-400 font-semibold text-sm">
        <i data-lucide="share-2" class="w-4 h-4"></i>
        <span>Primary Go-To-Market (GTM) Channels</span>
      </div>
      <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
        ${idea.gtm_channels ? escapeHtml(idea.gtm_channels) : '<span class="text-slate-500 italic">No GTM channels documented yet.</span>'}
      </div>
    </div>
  `;
}

// 3. Competition & Moat Pane
function renderPaneCompetition(idea) {
  const el = document.getElementById('pane-c-competition');
  if (!el) return;

  const moats = idea.moat_types || [];
  const competitors = idea.competitors || [];

  el.innerHTML = `
    <!-- Moat Types Selected -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2 text-brand-400 font-semibold text-sm">
          <i data-lucide="shield-check" class="w-4 h-4"></i>
          <span>Institutional Moat Classifications</span>
        </div>
      </div>
      <div class="flex flex-wrap gap-2 pt-1">
        ${moats.length > 0 ? moats.map(m => `
          <span class="px-3 py-1.5 rounded-xl bg-brand-950/80 border border-brand-800 text-brand-300 text-xs font-semibold flex items-center gap-1.5">
            <i data-lucide="check" class="w-3.5 h-3.5"></i>
            <span>${escapeHtml(m)}</span>
          </span>
        `).join('') : '<span class="text-xs text-slate-500 italic">No moats selected yet.</span>'}
      </div>

      <div class="pt-3">
        <span class="text-xs font-semibold text-slate-400">Defensibility Strategy Details:</span>
        <div class="mt-1.5 p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
          ${idea.moat_notes ? escapeHtml(idea.moat_notes) : '<span class="text-slate-500 italic">No defensibility strategy notes documented.</span>'}
        </div>
      </div>
    </div>

    <!-- Competitors Dynamic Table -->
    <div class="glass-card rounded-2xl border border-slate-800 overflow-hidden shadow-lg">
      <div class="p-4 border-b border-slate-800 flex items-center justify-between">
        <div>
          <h3 class="font-bold text-white text-sm">Competitor Landscape</h3>
          <p class="text-xs text-slate-400">Direct & indirect alternatives mapped against your exploitable gap.</p>
        </div>
        <button onclick="openCompetitorModal('${idea.id}')" class="px-3 py-1.5 bg-brand-600 hover:bg-brand-500 text-white rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors">
          <i data-lucide="plus" class="w-3.5 h-3.5"></i>
          <span>Add Competitor</span>
        </button>
      </div>

      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm text-slate-300">
          <thead class="bg-slate-900/80 text-xs uppercase font-semibold text-slate-400 border-b border-slate-800">
            <tr>
              <th class="py-3 px-4">Name</th>
              <th class="py-3 px-4">Type</th>
              <th class="py-3 px-4">Pricing</th>
              <th class="py-3 px-4">Strength</th>
              <th class="py-3 px-4">Exploitable Gap (Your Edge)</th>
              <th class="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${competitors.length > 0 ? competitors.map(c => `
              <tr>
                <td class="py-3 px-4 font-bold text-white">${escapeHtml(c.name)}</td>
                <td class="py-3 px-4">
                  <span class="px-2 py-0.5 rounded text-[11px] font-medium ${c.type === 'Direct' ? 'bg-rose-950 text-rose-300 border border-rose-800/40' : 'bg-slate-800 text-slate-300'}">
                    ${escapeHtml(c.type || 'Direct')}
                  </span>
                </td>
                <td class="py-3 px-4 text-xs">${escapeHtml(c.pricing || '--')}</td>
                <td class="py-3 px-4 text-xs text-slate-300">${escapeHtml(c.strength || '--')}</td>
                <td class="py-3 px-4 text-xs text-emerald-300 font-medium">${escapeHtml(c.exploitable_gap || '--')}</td>
                <td class="py-3 px-4 text-right">
                  <button onclick="handleDeleteCompetitor('${c.id}')" class="p-1 text-slate-500 hover:text-rose-400 transition-colors" title="Delete competitor">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                  </button>
                </td>
              </tr>
            `).join('') : `
              <tr>
                <td colspan="6" class="py-8 text-center text-slate-500 text-xs">
                  No competitors documented yet. Click "+ Add Competitor" to map incumbents.
                </td>
              </tr>
            `}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 4. Business Model & Unit Economics Pane
function renderPaneEconomics(idea) {
  const el = document.getElementById('pane-c-economics');
  if (!el) return;

  const margin = Number(idea.gross_margin_pct) || 0;
  let marginColor = 'text-rose-400';
  let marginBadge = 'High Cost Friction (<50%)';
  if (margin >= 70) {
    marginColor = 'text-emerald-400';
    marginBadge = 'Excellent Software Margins (≥70%)';
  } else if (margin >= 50) {
    marginColor = 'text-amber-400';
    marginBadge = 'Moderate Margins (50–69%)';
  }

  const ratio = idea.ltvCacRatio;
  let ratioBadge = 'Underperforming (<1.0x)';
  let ratioColor = 'text-rose-400';
  if (ratio >= 3) {
    ratioBadge = 'Highly Efficient (≥3.0x)';
    ratioColor = 'text-emerald-400';
  } else if (ratio >= 1.5) {
    ratioBadge = 'Acceptable (1.5x–2.9x)';
    ratioColor = 'text-amber-400';
  }

  el.innerHTML = `
    <!-- Unit Economics Cards -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      <div class="glass-card p-4 rounded-2xl border border-slate-800">
        <span class="text-xs uppercase font-semibold text-slate-400">Revenue Mechanism</span>
        <div class="text-lg font-bold text-white mt-1">${escapeHtml(idea.revenue_mechanism || 'SaaS Subscription')}</div>
        <p class="text-[11px] text-slate-500 mt-1">Core monetization model.</p>
      </div>

      <div class="glass-card p-4 rounded-2xl border border-slate-800">
        <span class="text-xs uppercase font-semibold text-slate-400">ARPU / Price</span>
        <div class="text-lg font-bold text-indigo-400 mt-1">${formatCurrency(idea.arpu)}</div>
        <p class="text-[11px] text-slate-500 mt-1">Avg annual revenue per customer.</p>
      </div>

      <div class="glass-card p-4 rounded-2xl border border-slate-800">
        <span class="text-xs uppercase font-semibold text-slate-400">Cost to Deliver (COGS)</span>
        <div class="text-lg font-bold text-slate-300 mt-1">${formatCurrency(idea.cogs)}</div>
        <p class="text-[11px] text-slate-500 mt-1">Hosting, support, data costs.</p>
      </div>

      <div class="glass-card p-4 rounded-2xl border border-slate-800 bg-emerald-950/20">
        <span class="text-xs uppercase font-semibold text-slate-400">Gross Margin %</span>
        <div class="text-2xl font-black ${marginColor} mt-1">${margin}%</div>
        <p class="text-[10px] ${marginColor} font-semibold mt-1">${marginBadge}</p>
      </div>
    </div>

    <!-- LTV vs CAC Card -->
    <div class="glass-card p-6 rounded-2xl border border-slate-800">
      <div class="flex items-center justify-between pb-4 border-b border-slate-800">
        <div>
          <h3 class="font-bold text-white text-base">Customer Acquisition & Lifetime Value</h3>
          <p class="text-xs text-slate-400">Sustained unit profitability benchmark.</p>
        </div>
        <div class="text-right">
          <span class="text-xs uppercase font-semibold text-slate-400 block">LTV : CAC Ratio</span>
          <span class="text-2xl font-black ${ratioColor}">${ratio > 0 ? ratio + 'x' : '--'}</span>
          <span class="text-[10px] ${ratioColor} font-semibold block">${ratioBadge}</span>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-6 mt-4">
        <div class="p-4 bg-slate-900/80 rounded-xl border border-slate-800">
          <span class="text-xs font-semibold text-slate-400 uppercase">Estimated Lifetime Value (LTV)</span>
          <div class="text-2xl font-bold text-white mt-1">${formatCurrency(idea.ltv)}</div>
          <p class="text-xs text-slate-500 mt-1">Total expected margin-adjusted revenue from a retained customer.</p>
        </div>

        <div class="p-4 bg-slate-900/80 rounded-xl border border-slate-800">
          <span class="text-xs font-semibold text-slate-400 uppercase">Estimated Acquisition Cost (CAC)</span>
          <div class="text-2xl font-bold text-white mt-1">${formatCurrency(idea.cac)}</div>
          <p class="text-xs text-slate-500 mt-1">Sales, marketing, ad spend, and demo costs per converted user.</p>
        </div>
      </div>
    </div>
  `;
}

// 5. Execution & Feasibility Pane
function renderPaneExecution(idea) {
  const el = document.getElementById('pane-c-execution');
  if (!el) return;

  el.innerHTML = `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div class="glass-card p-5 rounded-2xl border border-slate-800">
        <div class="flex items-center justify-between">
          <span class="text-xs uppercase font-semibold text-slate-400">Estimated Launch Window</span>
          <span class="p-2 rounded-xl bg-brand-950 text-brand-400">
            <i data-lucide="clock" class="w-4 h-4"></i>
          </span>
        </div>
        <div class="text-2xl font-extrabold text-white mt-1">${idea.v1_weeks_to_launch || 4} Weeks</div>
        <p class="text-xs text-slate-500 mt-1">Time to deploy functional V1 to test with real users.</p>
      </div>

      <div class="glass-card p-5 rounded-2xl border border-slate-800">
        <div class="flex items-center justify-between">
          <span class="text-xs uppercase font-semibold text-slate-400">Upfront Capital Needed</span>
          <span class="p-2 rounded-xl bg-emerald-950 text-emerald-400">
            <i data-lucide="wallet" class="w-4 h-4"></i>
          </span>
        </div>
        <div class="text-2xl font-extrabold text-emerald-400 mt-1">${formatCurrency(idea.upfront_capital)}</div>
        <p class="text-xs text-slate-500 mt-1">Initial cloud, domain, API, and setup budget.</p>
      </div>
    </div>

    <!-- V1 Scope -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center gap-2 text-indigo-400 font-semibold text-sm">
        <i data-lucide="package" class="w-4 h-4"></i>
        <span>V1 Core MVP Scope</span>
      </div>
      <p class="text-xs text-slate-400">Bare minimum feature set required to deliver the primary value proposition:</p>
      <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
        ${idea.v1_scope ? escapeHtml(idea.v1_scope) : '<span class="text-slate-500 italic">No MVP scope specified yet.</span>'}
      </div>
    </div>

    <!-- Operational & Regulatory Risks -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-3">
      <div class="flex items-center gap-2 text-rose-400 font-semibold text-sm">
        <i data-lucide="alert-triangle" class="w-4 h-4"></i>
        <span>Regulatory, Operational & Technical Risks</span>
      </div>
      <div class="p-3.5 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
        ${idea.risks ? escapeHtml(idea.risks) : '<span class="text-slate-500 italic">No risks documented yet.</span>'}
      </div>
    </div>
  `;
}

// 6. Evidence & Hypothesis Tracker Pane
function renderPaneEvidence(idea) {
  const el = document.getElementById('pane-c-evidence');
  if (!el) return;

  const evidence = idea.evidence || [];
  const hypotheses = idea.hypotheses || [];

  el.innerHTML = `
    <!-- Sub-section 1: Primary Evidence Logs -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 class="font-bold text-white text-base flex items-center gap-2">
            <i data-lucide="phone-call" class="w-5 h-5 text-emerald-400"></i>
            <span>Primary Evidence Log (Real-World Touchpoints)</span>
          </h3>
          <p class="text-xs text-slate-400 mt-0.5">Recorded customer interviews, field observations, surveys, and pre-orders.</p>
        </div>
        <button onclick="openEvidenceModal('${idea.id}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-md shadow-emerald-600/20">
          <i data-lucide="plus" class="w-4 h-4"></i>
          <span>Log Touchpoint</span>
        </button>
      </div>

      <!-- Evidence Cards Grid -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
        ${evidence.length > 0 ? evidence.map(ev => `
          <div class="p-4 bg-slate-900/80 rounded-xl border border-slate-800 hover:border-slate-700 transition-colors flex flex-col justify-between">
            <div>
              <div class="flex items-center justify-between gap-2 mb-2">
                <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-950 text-emerald-300 border border-emerald-800/60">
                  ${escapeHtml(ev.touchpoint_type)}
                </span>
                <span class="text-[11px] text-slate-500">${formatDate(ev.evidence_date)}</span>
              </div>
              <div class="text-xs font-semibold text-slate-300">
                Respondent: <span class="text-white">${escapeHtml(ev.respondent_profile || 'Anonymous')}</span>
              </div>
              <p class="text-xs text-slate-300 mt-2 leading-relaxed bg-slate-950/60 p-2.5 rounded-lg border border-slate-800/80">
                "${escapeHtml(ev.key_takeaways)}"
              </p>
            </div>

            ${(ev.has_commitment || ev.commitment_signals) ? `
              <div class="mt-3 pt-2 border-t border-slate-800/80 flex items-center gap-1.5 text-xs text-amber-300 font-medium">
                <i data-lucide="gem" class="w-3.5 h-3.5 text-amber-400 shrink-0"></i>
                <span class="truncate">Commitment: ${escapeHtml(ev.commitment_signals || 'Signal secured')}</span>
              </div>
            ` : ''}
          </div>
        `).join('') : `
          <div class="col-span-full py-8 text-center text-slate-500 text-xs">
            No primary evidence logged yet. Get out of the building and talk to customers!
          </div>
        `}
      </div>
    </div>

    <!-- Sub-section 2: Hypothesis Board -->
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 class="font-bold text-white text-base flex items-center gap-2">
            <i data-lucide="check-check" class="w-5 h-5 text-indigo-400"></i>
            <span>Hypothesis Board (Core Assumptions)</span>
          </h3>
          <p class="text-xs text-slate-400 mt-0.5">Toggle status as you uncover real proof in the market.</p>
        </div>
        <button onclick="openHypothesisModal('${idea.id}')" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-md shadow-indigo-600/20">
          <i data-lucide="plus" class="w-4 h-4"></i>
          <span>Add Assumption</span>
        </button>
      </div>

      <!-- Hypothesis Cards -->
      <div class="space-y-3 pt-2">
        ${hypotheses.length > 0 ? hypotheses.map(h => {
          let statusColor = 'bg-slate-800 text-slate-300 border-slate-700';
          if (h.status === 'Validated') statusColor = 'bg-emerald-950 text-emerald-300 border-emerald-800/80';
          if (h.status === 'Invalidated') statusColor = 'bg-rose-950 text-rose-300 border-rose-800/80';

          return `
            <div class="p-4 bg-slate-900/80 rounded-xl border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="flex-1">
                <div class="flex items-center gap-2">
                  <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${statusColor}">
                    ${escapeHtml(h.status)}
                  </span>
                  <span class="text-xs font-medium text-white">${escapeHtml(h.assumption)}</span>
                </div>
                ${h.supporting_notes ? `
                  <p class="text-[11px] text-slate-400 mt-1 pl-1">
                    Proof Notes: ${escapeHtml(h.supporting_notes)}
                  </p>
                ` : ''}
              </div>

              <!-- Status Switcher Controls -->
              <div class="flex items-center gap-1.5 shrink-0">
                <button onclick="updateHypothesisStatus('${h.id}', 'Untested')" class="px-2 py-1 rounded text-[11px] font-medium transition-colors ${h.status === 'Untested' ? 'bg-slate-700 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'}">
                  Untested
                </button>
                <button onclick="updateHypothesisStatus('${h.id}', 'Validated')" class="px-2 py-1 rounded text-[11px] font-medium transition-colors ${h.status === 'Validated' ? 'bg-emerald-600 text-white' : 'bg-slate-900 text-emerald-400 hover:bg-emerald-950'}">
                  Validated
                </button>
                <button onclick="updateHypothesisStatus('${h.id}', 'Invalidated')" class="px-2 py-1 rounded text-[11px] font-medium transition-colors ${h.status === 'Invalidated' ? 'bg-rose-600 text-white' : 'bg-slate-900 text-rose-400 hover:bg-rose-950'}">
                  Invalidated
                </button>
                <button onclick="handleDeleteHypothesis('${h.id}')" class="p-1 text-slate-500 hover:text-rose-400 ml-1" title="Delete Assumption">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
          `;
        }).join('') : `
          <div class="py-8 text-center text-slate-500 text-xs">
            No assumptions documented yet. What must be true for this business to succeed?
          </div>
        `}
      </div>
    </div>
  `;
}

// 7. Weekly Sprint Logs Pane
function renderPaneSprints(idea) {
  const el = document.getElementById('pane-c-sprints');
  if (!el) return;

  const sprints = idea.sprints || [];

  el.innerHTML = `
    <div class="glass-card p-5 rounded-2xl border border-slate-800 space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 class="font-bold text-white text-base flex items-center gap-2">
            <i data-lucide="calendar" class="w-5 h-5 text-indigo-400"></i>
            <span>Weekly Accountability & Research Feed</span>
          </h3>
          <p class="text-xs text-slate-400 mt-0.5">Chronological progress logs to stay on track and resolve team blockers.</p>
        </div>
        <button onclick="openSprintModal('${idea.id}')" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-md shadow-indigo-600/20">
          <i data-lucide="plus" class="w-4 h-4"></i>
          <span>Log Sprint Update</span>
        </button>
      </div>

      <div class="space-y-4 pt-2">
        ${sprints.length > 0 ? sprints.map(sp => `
          <div class="p-5 bg-slate-900/80 rounded-xl border border-slate-800 space-y-3">
            <div class="flex items-center justify-between pb-2 border-b border-slate-800/80">
              <span class="text-xs font-bold text-brand-300">
                Week Starting: ${formatDate(sp.week_start)}
              </span>
              <span class="text-[11px] text-slate-500">${formatDate(sp.created_at)}</span>
            </div>

            <div>
              <span class="text-xs font-semibold uppercase text-slate-400 block mb-1">Research & Progress:</span>
              <p class="text-xs text-slate-200 leading-relaxed whitespace-pre-wrap">${escapeHtml(sp.research_summary)}</p>
            </div>

            ${sp.blockers ? `
              <div class="p-3 bg-rose-950/30 rounded-lg border border-rose-900/40">
                <span class="text-xs font-semibold uppercase text-rose-300 block mb-0.5">Blockers:</span>
                <p class="text-xs text-rose-200 leading-relaxed">${escapeHtml(sp.blockers)}</p>
              </div>
            ` : ''}

            ${sp.next_week_goals ? `
              <div class="p-3 bg-emerald-950/30 rounded-lg border border-emerald-900/40">
                <span class="text-xs font-semibold uppercase text-emerald-300 block mb-0.5">Next Week Targets:</span>
                <p class="text-xs text-emerald-200 leading-relaxed">${escapeHtml(sp.next_week_goals)}</p>
              </div>
            ` : ''}
          </div>
        `).join('') : `
          <div class="py-12 text-center text-slate-500 text-xs">
            No sprint logs posted yet. Share what you learned this week!
          </div>
        `}
      </div>
    </div>
  `;
}

// 8. Peer Reviews & Scores Pane
function renderPaneReviews(idea) {
  const el = document.getElementById('pane-c-reviews');
  if (!el) return;

  const reviews = idea.reviews || [];

  el.innerHTML = `
    <!-- Top Summary Banner -->
    <div class="glass-card p-6 rounded-2xl border border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-6">
      <div>
        <span class="text-xs uppercase font-bold text-brand-400 tracking-wider">Cohort Consensus</span>
        <h3 class="text-3xl font-extrabold text-white mt-1">
          ${idea.avgWeightedScore > 0 ? idea.avgWeightedScore : '--'}
          <span class="text-sm font-normal text-slate-400"> / 10 Average Weighted Score</span>
        </h3>
        <p class="text-xs text-slate-400 mt-1">Based on ${reviews.length} peer evaluation${reviews.length === 1 ? '' : 's'} across the 5 weighted criteria.</p>
      </div>

      <button onclick="openReviewModal('${idea.id}')" class="px-4 py-2.5 bg-brand-600 hover:bg-brand-500 text-white rounded-xl text-xs font-bold transition-colors shadow-lg shadow-brand-600/30 flex items-center gap-2 self-start md:self-auto">
        <i data-lucide="star" class="w-4 h-4"></i>
        <span>${reviews.some(r => r.reviewer_id === currentUser?.id) ? 'Update My Review' : 'Rate This Idea'}</span>
      </button>
    </div>

    <!-- Criteria Breakdown Progress Bars -->
    <div class="glass-card p-6 rounded-2xl border border-slate-800 space-y-4">
      <h4 class="text-sm font-bold text-white uppercase tracking-wider">Weighted Criteria Breakdown</h4>

      <div class="space-y-3 text-xs">
        <div>
          <div class="flex justify-between font-semibold mb-1">
            <span class="text-slate-300">Customer Demand (30% weight)</span>
            <span class="text-brand-400">${idea.avgDemand > 0 ? idea.avgDemand + ' / 10' : '--'}</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div class="h-full bg-brand-500 rounded-full" style="width: ${(idea.avgDemand / 10) * 100}%"></div>
          </div>
        </div>

        <div>
          <div class="flex justify-between font-semibold mb-1">
            <span class="text-slate-300">Market Potential (20% weight)</span>
            <span class="text-brand-400">${idea.avgMarket > 0 ? idea.avgMarket + ' / 10' : '--'}</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div class="h-full bg-indigo-500 rounded-full" style="width: ${(idea.avgMarket / 10) * 100}%"></div>
          </div>
        </div>

        <div>
          <div class="flex justify-between font-semibold mb-1">
            <span class="text-slate-300">Unit Economics (20% weight)</span>
            <span class="text-brand-400">${idea.avgEcon > 0 ? idea.avgEcon + ' / 10' : '--'}</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div class="h-full bg-emerald-500 rounded-full" style="width: ${(idea.avgEcon / 10) * 100}%"></div>
          </div>
        </div>

        <div>
          <div class="flex justify-between font-semibold mb-1">
            <span class="text-slate-300">Team-Idea Fit & Speed (20% weight)</span>
            <span class="text-brand-400">${idea.avgFit > 0 ? idea.avgFit + ' / 10' : '--'}</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div class="h-full bg-amber-500 rounded-full" style="width: ${(idea.avgFit / 10) * 100}%"></div>
          </div>
        </div>

        <div>
          <div class="flex justify-between font-semibold mb-1">
            <span class="text-slate-300">Defensibility & Moat (10% weight)</span>
            <span class="text-brand-400">${idea.avgDefensibility > 0 ? idea.avgDefensibility + ' / 10' : '--'}</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div class="h-full bg-rose-500 rounded-full" style="width: ${(idea.avgDefensibility / 10) * 100}%"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- Qualitative Reviews Feed -->
    <div class="glass-card p-6 rounded-2xl border border-slate-800 space-y-4">
      <h4 class="text-sm font-bold text-white uppercase tracking-wider">Peer Feedback & Written Critiques</h4>
      <div class="space-y-4 pt-1">
        ${reviews.length > 0 ? reviews.map(r => {
          const reviewerName = r.profiles?.full_name || r.profiles?.email?.split('@')[0] || 'Peer Reviewer';
          return `
            <div class="p-4 bg-slate-900/80 rounded-xl border border-slate-800 space-y-2">
              <div class="flex items-center justify-between">
                <span class="font-bold text-sm text-slate-200">${escapeHtml(reviewerName)}</span>
                <span class="text-xs font-bold text-amber-400 bg-amber-950/80 px-2.5 py-0.5 rounded-full border border-amber-800/60">
                  ★ ${r.weighted_score} / 10
                </span>
              </div>
              <p class="text-xs text-slate-300 leading-relaxed italic">
                "${escapeHtml(r.comments || 'No written comments provided.')}"
              </p>
              <div class="text-[10px] text-slate-500 text-right">${formatDate(r.updated_at || r.created_at)}</div>
            </div>
          `;
        }).join('') : `
          <div class="py-8 text-center text-slate-500 text-xs">
            No peer reviews submitted yet. Be the first to evaluate this idea!
          </div>
        `}
      </div>
    </div>
  `;
}

// ==========================================
// 3. RENDER MATRIX (COMPARISON & RANKING)
// ==========================================
function renderMatrix() {
  const podiumEl = document.getElementById('matrix-podium');
  const tbodyEl = document.getElementById('matrix-table-body');
  if (!tbodyEl) return;

  // Sort ideas by weighted score descending, then by completeness
  const sorted = [...allIdeas].sort((a, b) => {
    if (b.avgWeightedScore !== a.avgWeightedScore) {
      return b.avgWeightedScore - a.avgWeightedScore;
    }
    return b.completenessPct - a.completenessPct;
  });

  // Render Podium (Top 3)
  if (podiumEl) {
    const top3 = sorted.slice(0, 3);
    const medals = [
      { rank: '#1', title: 'Highest Conviction', border: 'border-amber-500/60', text: 'text-amber-400', bg: 'bg-amber-950/30' },
      { rank: '#2', title: 'Runner Up', border: 'border-slate-400/60', text: 'text-slate-300', bg: 'bg-slate-900/40' },
      { rank: '#3', title: 'Third Place', border: 'border-amber-700/60', text: 'text-amber-600', bg: 'bg-amber-950/20' }
    ];

    if (top3.length > 0) {
      podiumEl.innerHTML = top3.map((idea, idx) => {
        const medal = medals[idx];
        return `
          <div onclick="openIdeaDossier('${idea.id}')" class="glass-card p-5 rounded-2xl border ${medal.border} ${medal.bg} cursor-pointer hover:scale-[1.01] transition-transform">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs uppercase font-extrabold ${medal.text}">${medal.rank} — ${medal.title}</span>
              <span class="text-lg font-black ${medal.text}">★ ${idea.avgWeightedScore > 0 ? idea.avgWeightedScore : '--'}</span>
            </div>
            <h4 class="text-lg font-bold text-white truncate">${escapeHtml(idea.title)}</h4>
            <p class="text-xs text-slate-400 line-clamp-1 mt-1">${escapeHtml(idea.tagline || '')}</p>
            <div class="mt-4 pt-3 border-t border-slate-800/80 flex justify-between text-xs text-slate-400">
              <span>SOM: <strong class="text-white">${formatCurrency(idea.som)}</strong></span>
              <span>Margin: <strong class="text-emerald-400">${idea.gross_margin_pct}%</strong></span>
            </div>
          </div>
        `;
      }).join('');
    } else {
      podiumEl.innerHTML = `
        <div class="col-span-full py-8 text-center text-slate-500 text-xs">
          Add startup ideas to view leaderboard rankings.
        </div>
      `;
    }
  }

  // Render Comparison Matrix Table
  if (sorted.length === 0) {
    tbodyEl.innerHTML = `
      <tr>
        <td colspan="9" class="py-12 text-center text-slate-500 text-xs">
          No startup ideas recorded in this cohort yet.
        </td>
      </tr>
    `;
    initIcons();
    return;
  }

  tbodyEl.innerHTML = sorted.map((idea, idx) => {
    const isPainkiller = idea.pain_classification === 'Painkiller';
    const primaryMoat = (idea.moat_types && idea.moat_types[0]) || 'Unspecified';

    return `
      <tr class="hover:bg-slate-900/60 transition-colors">
        <td class="py-4 px-4 font-medium">
          <div class="flex items-center gap-2">
            <span class="w-6 h-6 rounded-full bg-slate-800 text-[11px] font-bold text-slate-300 flex items-center justify-center">
              ${idx + 1}
            </span>
            <div>
              <div onclick="openIdeaDossier('${idea.id}')" class="font-bold text-white hover:text-brand-400 cursor-pointer">
                ${escapeHtml(idea.title)}
              </div>
              <div class="text-[11px] text-slate-500">${escapeHtml(idea.profiles?.full_name || 'Founder')}</div>
            </div>
          </div>
        </td>

        <td class="py-4 px-4 text-center">
          <span class="text-sm font-extrabold text-amber-400 bg-amber-950/60 px-2.5 py-1 rounded-lg border border-amber-800/60">
            ★ ${idea.avgWeightedScore > 0 ? idea.avgWeightedScore : '--'}
          </span>
        </td>

        <td class="py-4 px-4">
          <div class="space-y-1">
            <span class="px-2 py-0.5 rounded text-[10px] font-semibold ${isPainkiller ? 'bg-rose-950 text-rose-300' : 'bg-emerald-950 text-emerald-300'}">
              ${isPainkiller ? '💊 Painkiller' : '🍊 Vitamin'}
            </span>
            <div class="text-[11px] text-slate-400 truncate max-w-[120px]" title="${escapeHtml(primaryMoat)}">
              🛡️ ${escapeHtml(primaryMoat)}
            </div>
          </div>
        </td>

        <td class="py-4 px-4 text-right font-mono text-xs font-semibold text-white">
          ${formatCurrency(idea.som)}
        </td>

        <td class="py-4 px-4 text-right">
          <span class="font-bold text-xs ${Number(idea.gross_margin_pct) >= 70 ? 'text-emerald-400' : 'text-amber-400'}">
            ${idea.gross_margin_pct}%
          </span>
        </td>

        <td class="py-4 px-4 text-center text-xs font-mono">
          <span class="${idea.ltvCacRatio >= 3 ? 'text-emerald-400 font-bold' : 'text-slate-300'}">
            ${idea.ltvCacRatio > 0 ? idea.ltvCacRatio + 'x' : '--'}
          </span>
        </td>

        <td class="py-4 px-4 text-center text-xs font-medium text-slate-300">
          ${idea.v1_weeks_to_launch || 4} wks
        </td>

        <td class="py-4 px-4 text-center text-xs">
          <span class="text-emerald-400 font-bold">${idea.touchpointsCount}</span>
          <span class="text-slate-500">/</span>
          <span class="text-amber-400 font-bold">${idea.commitmentSignalsCount} 💎</span>
        </td>

        <td class="py-4 px-4 text-center">
          <button onclick="openIdeaDossier('${idea.id}')" class="px-2.5 py-1 bg-slate-800 hover:bg-brand-600 text-slate-200 hover:text-white rounded-lg text-xs font-medium transition-colors">
            View
          </button>
        </td>
      </tr>
    `;
  }).join('');

  initIcons();
}

// ==========================================
// NAVIGATION & MODALS
// ==========================================
function navigateTo(viewName) {
  activeView = viewName;

  document.querySelectorAll('nav button').forEach(btn => {
    btn.classList.remove('text-white', 'bg-slate-900');
    btn.classList.add('text-slate-400');
  });

  const activeBtn = document.getElementById(`nav-${viewName}`);
  if (activeBtn) {
    activeBtn.classList.add('text-white', 'bg-slate-900');
    activeBtn.classList.remove('text-slate-400');
  }

  document.getElementById('section-overview')?.classList.toggle('hidden', viewName !== 'overview');
  document.getElementById('section-dossier')?.classList.toggle('hidden', viewName !== 'dossier');
  document.getElementById('section-matrix')?.classList.toggle('hidden', viewName !== 'matrix');

  if (viewName === 'overview') renderOverview();
  if (viewName === 'dossier') renderDossier();
  if (viewName === 'matrix') renderMatrix();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openModal(id) {
  document.getElementById(id)?.classList.remove('hidden');
  initIcons();
}

function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

// Modal Form Tab Switching for Idea Create/Edit
function switchModalFormTab(tabKey) {
  activeModalTab = tabKey;
  document.querySelectorAll('.modal-form-tab').forEach(b => {
    b.classList.remove('text-brand-400', 'border-brand-500');
    b.classList.add('text-slate-400', 'border-transparent');
  });

  const btn = document.getElementById(`modal-tab-${tabKey}`);
  if (btn) {
    btn.classList.add('text-brand-400', 'border-brand-500');
    btn.classList.remove('text-slate-400', 'border-transparent');
  }

  document.querySelectorAll('.modal-pane').forEach(p => p.classList.add('hidden'));
  document.getElementById(`modal-pane-${tabKey}`)?.classList.remove('hidden');
}

// Auto Calculate Gross Margin in Modal
function calculateModalGrossMargin() {
  const arpu = parseFloat(document.getElementById('idea-arpu')?.value) || 0;
  const cogs = parseFloat(document.getElementById('idea-cogs')?.value) || 0;
  const displayEl = document.getElementById('idea-margin-display');
  const hiddenInput = document.getElementById('idea-gross-margin');

  if (arpu <= 0) {
    if (displayEl) displayEl.textContent = '--%';
    if (hiddenInput) hiddenInput.value = '0';
    return;
  }

  const margin = Math.round(((arpu - cogs) / arpu) * 100);
  if (displayEl) displayEl.textContent = `${margin}%`;
  if (hiddenInput) hiddenInput.value = margin.toString();
}

// Open Idea Create Modal
function openCreateIdeaModal() {
  const form = document.getElementById('form-idea');
  if (form) form.reset();
  document.getElementById('idea-edit-id').value = '';
  document.getElementById('modal-idea-title').textContent = 'New Startup Research Profile';
  document.getElementById('btn-save-idea-text').textContent = 'Create Idea';
  document.getElementById('idea-margin-display').textContent = '--%';

  switchModalFormTab('m-general');
  openModal('modal-idea');
}

// Open Idea Edit Modal
function openEditIdeaModal(ideaId) {
  const idea = allIdeas.find(i => i.id === ideaId);
  if (!idea) return;

  document.getElementById('idea-edit-id').value = idea.id;
  document.getElementById('modal-idea-title').textContent = 'Edit Startup Research Profile';
  document.getElementById('btn-save-idea-text').textContent = 'Update Profile';

  document.getElementById('idea-title').value = idea.title || '';
  document.getElementById('idea-tagline').value = idea.tagline || '';
  document.getElementById('idea-status').value = idea.status || 'Ideation';

  // Pain radio
  const radios = document.getElementsByName('idea-pain');
  for (const r of radios) {
    r.checked = (r.value === idea.pain_classification);
  }

  document.getElementById('idea-target-user').value = idea.target_user || '';
  document.getElementById('idea-economic-buyer').value = idea.economic_buyer || '';
  document.getElementById('idea-alternatives').value = idea.current_alternatives || '';
  document.getElementById('idea-switching-friction').value = idea.switching_friction || '';

  document.getElementById('idea-tam').value = idea.tam || '';
  document.getElementById('idea-sam').value = idea.sam || '';
  document.getElementById('idea-som').value = idea.som || '';
  document.getElementById('idea-why-now').value = idea.why_now || '';
  document.getElementById('idea-catalyst-urls').value = idea.market_catalyst_urls || '';
  document.getElementById('idea-gtm-channels').value = idea.gtm_channels || '';

  // Moat checkboxes
  const moats = idea.moat_types || [];
  const moatChecks = document.getElementsByName('moat-type');
  for (const c of moatChecks) {
    c.checked = moats.includes(c.value);
  }
  document.getElementById('idea-moat-notes').value = idea.moat_notes || '';

  document.getElementById('idea-revenue-mechanism').value = idea.revenue_mechanism || 'SaaS Subscription';
  document.getElementById('idea-arpu').value = idea.arpu || '';
  document.getElementById('idea-cogs').value = idea.cogs || '';
  document.getElementById('idea-gross-margin').value = idea.gross_margin_pct || '0';
  document.getElementById('idea-margin-display').textContent = `${idea.gross_margin_pct || 0}%`;
  document.getElementById('idea-ltv').value = idea.ltv || '';
  document.getElementById('idea-cac').value = idea.cac || '';

  document.getElementById('idea-v1-scope').value = idea.v1_scope || '';
  document.getElementById('idea-weeks-launch').value = idea.v1_weeks_to_launch || 4;
  document.getElementById('idea-upfront-capital').value = idea.upfront_capital || 0;
  document.getElementById('idea-risks').value = idea.risks || '';

  switchModalFormTab('m-general');
  openModal('modal-idea');
}

// Handle Save Idea (Create or Update)
async function handleSaveIdea(e) {
  e.preventDefault();
  if (!currentUser) return;

  const editId = document.getElementById('idea-edit-id').value;
  const painRadios = document.getElementsByName('idea-pain');
  let selectedPain = 'Painkiller';
  for (const r of painRadios) {
    if (r.checked) selectedPain = r.value;
  }

  const selectedMoats = [];
  const moatChecks = document.getElementsByName('moat-type');
  for (const c of moatChecks) {
    if (c.checked) selectedMoats.push(c.value);
  }

  const payload = {
    title: document.getElementById('idea-title').value.trim(),
    tagline: document.getElementById('idea-tagline').value.trim(),
    status: document.getElementById('idea-status').value,
    pain_classification: selectedPain,

    target_user: document.getElementById('idea-target-user').value.trim(),
    economic_buyer: document.getElementById('idea-economic-buyer').value.trim(),
    current_alternatives: document.getElementById('idea-alternatives').value.trim(),
    switching_friction: document.getElementById('idea-switching-friction').value.trim(),

    tam: parseFloat(document.getElementById('idea-tam').value) || 0,
    sam: parseFloat(document.getElementById('idea-sam').value) || 0,
    som: parseFloat(document.getElementById('idea-som').value) || 0,
    why_now: document.getElementById('idea-why-now').value.trim(),
    market_catalyst_urls: document.getElementById('idea-catalyst-urls').value.trim(),
    gtm_channels: document.getElementById('idea-gtm-channels').value.trim(),

    moat_types: selectedMoats,
    moat_notes: document.getElementById('idea-moat-notes').value.trim(),

    revenue_mechanism: document.getElementById('idea-revenue-mechanism').value,
    arpu: parseFloat(document.getElementById('idea-arpu').value) || 0,
    cogs: parseFloat(document.getElementById('idea-cogs').value) || 0,
    gross_margin_pct: parseFloat(document.getElementById('idea-gross-margin').value) || 0,
    ltv: parseFloat(document.getElementById('idea-ltv').value) || 0,
    cac: parseFloat(document.getElementById('idea-cac').value) || 0,

    v1_scope: document.getElementById('idea-v1-scope').value.trim(),
    v1_weeks_to_launch: parseInt(document.getElementById('idea-weeks-launch').value, 10) || 4,
    upfront_capital: parseFloat(document.getElementById('idea-upfront-capital').value) || 0,
    risks: document.getElementById('idea-risks').value.trim(),
    updated_at: new Date().toISOString()
  };

  try {
    if (editId) {
      // Update
      const { error } = await supabaseClient
        .from('ideas')
        .update(payload)
        .eq('id', editId);

      if (error) throw error;
      showToast('Idea profile updated successfully!', 'success');
    } else {
      // Insert
      payload.user_id = currentUser.id;
      const { data, error } = await supabaseClient
        .from('ideas')
        .insert(payload)
        .select()
        .single();

      if (error) throw error;
      showToast('New startup idea created!', 'success');
      currentIdeaId = data.id;
      if (window.confetti) window.confetti();
    }

    closeModal('modal-idea');
    await fetchWorkspaceData();
  } catch (err) {
    console.error('Error saving idea:', err);
    showToast('Failed to save idea: ' + err.message, 'error');
  }
}

// Update Stage from header
async function updateIdeaStage(ideaId, newStatus) {
  try {
    const { error } = await supabaseClient
      .from('ideas')
      .update({ status: newStatus, updated_at: new Date().toISOString() })
      .eq('id', ideaId);

    if (error) throw error;
    showToast(`Pipeline stage updated to ${newStatus}`, 'success');
    await fetchWorkspaceData();
  } catch (e) {
    showToast('Failed to update stage: ' + e.message, 'error');
  }
}

// Delete Idea
async function handleDeleteIdea(ideaId) {
  if (!confirm('Are you sure you want to delete this startup idea and all its research data?')) return;
  try {
    const { error } = await supabaseClient
      .from('ideas')
      .delete()
      .eq('id', ideaId);

    if (error) throw error;
    showToast('Idea removed from workspace', 'info');
    navigateTo('overview');
    await fetchWorkspaceData();
  } catch (e) {
    showToast('Failed to delete idea: ' + e.message, 'error');
  }
}

// Evidence Modal & Handler
function openEvidenceModal(ideaId) {
  document.getElementById('evidence-idea-id').value = ideaId || currentIdeaId;
  document.getElementById('evidence-date').value = new Date().toISOString().split('T')[0];
  document.getElementById('form-evidence')?.reset();
  document.getElementById('evidence-idea-id').value = ideaId || currentIdeaId;
  document.getElementById('evidence-date').value = new Date().toISOString().split('T')[0];
  openModal('modal-evidence');
}

async function handleSaveEvidence(e) {
  e.preventDefault();
  if (!currentUser) return;

  const ideaId = document.getElementById('evidence-idea-id').value;
  const payload = {
    idea_id: ideaId,
    user_id: currentUser.id,
    touchpoint_type: document.getElementById('evidence-type').value,
    evidence_date: document.getElementById('evidence-date').value,
    respondent_profile: document.getElementById('evidence-respondent').value.trim(),
    key_takeaways: document.getElementById('evidence-takeaways').value.trim(),
    has_commitment: document.getElementById('evidence-has-commitment').checked,
    commitment_signals: document.getElementById('evidence-commitment-details').value.trim()
  };

  try {
    const { error } = await supabaseClient
      .from('evidence_logs')
      .insert(payload);

    if (error) throw error;
    showToast('Customer evidence logged!', 'success');
    closeModal('modal-evidence');
    await fetchWorkspaceData();
  } catch (err) {
    showToast('Failed to log evidence: ' + err.message, 'error');
  }
}

// Hypothesis Modal & Handler
function openHypothesisModal(ideaId) {
  document.getElementById('hypothesis-idea-id').value = ideaId || currentIdeaId;
  document.getElementById('form-hypothesis')?.reset();
  document.getElementById('hypothesis-idea-id').value = ideaId || currentIdeaId;
  openModal('modal-hypothesis');
}

async function handleSaveHypothesis(e) {
  e.preventDefault();
  if (!currentUser) return;

  const ideaId = document.getElementById('hypothesis-idea-id').value;
  const payload = {
    idea_id: ideaId,
    user_id: currentUser.id,
    assumption: document.getElementById('hypothesis-text').value.trim(),
    status: document.getElementById('hypothesis-status').value,
    supporting_notes: document.getElementById('hypothesis-notes').value.trim()
  };

  try {
    const { error } = await supabaseClient
      .from('hypotheses')
      .insert(payload);

    if (error) throw error;
    showToast('Startup assumption added!', 'success');
    closeModal('modal-hypothesis');
    await fetchWorkspaceData();
  } catch (err) {
    showToast('Failed to add hypothesis: ' + err.message, 'error');
  }
}

async function updateHypothesisStatus(id, newStatus) {
  try {
    const { error } = await supabaseClient
      .from('hypotheses')
      .update({ status: newStatus })
      .eq('id', id);

    if (error) throw error;
    showToast(`Hypothesis marked as ${newStatus}`, 'info');
    if (newStatus === 'Validated' && window.confetti) {
      window.confetti();
    }
    await fetchWorkspaceData();
  } catch (e) {
    showToast('Failed to update hypothesis: ' + e.message, 'error');
  }
}

async function handleDeleteHypothesis(id) {
  try {
    const { error } = await supabaseClient
      .from('hypotheses')
      .delete()
      .eq('id', id);

    if (error) throw error;
    showToast('Assumption deleted', 'info');
    await fetchWorkspaceData();
  } catch (e) {
    showToast('Error deleting assumption: ' + e.message, 'error');
  }
}

// Sprint Log Modal & Handler
function openSprintModal(ideaId) {
  document.getElementById('sprint-idea-id').value = ideaId || currentIdeaId;
  document.getElementById('form-sprint')?.reset();
  document.getElementById('sprint-idea-id').value = ideaId || currentIdeaId;
  document.getElementById('sprint-date').value = new Date().toISOString().split('T')[0];
  openModal('modal-sprint');
}

async function handleSaveSprint(e) {
  e.preventDefault();
  if (!currentUser) return;

  const ideaId = document.getElementById('sprint-idea-id').value;
  const payload = {
    idea_id: ideaId,
    user_id: currentUser.id,
    week_start: document.getElementById('sprint-date').value,
    research_summary: document.getElementById('sprint-summary').value.trim(),
    blockers: document.getElementById('sprint-blockers').value.trim(),
    next_week_goals: document.getElementById('sprint-goals').value.trim()
  };

  try {
    const { error } = await supabaseClient
      .from('sprint_logs')
      .insert(payload);

    if (error) throw error;
    showToast('Weekly sprint update posted!', 'success');
    closeModal('modal-sprint');
    await fetchWorkspaceData();
  } catch (err) {
    showToast('Failed to post sprint update: ' + err.message, 'error');
  }
}

// Competitor Modal & Handler
function openCompetitorModal(ideaId) {
  document.getElementById('competitor-idea-id').value = ideaId || currentIdeaId;
  document.getElementById('form-competitor')?.reset();
  document.getElementById('competitor-idea-id').value = ideaId || currentIdeaId;
  openModal('modal-competitor');
}

async function handleSaveCompetitor(e) {
  e.preventDefault();
  if (!currentUser) return;

  const ideaId = document.getElementById('competitor-idea-id').value;
  const payload = {
    idea_id: ideaId,
    user_id: currentUser.id,
    name: document.getElementById('competitor-name').value.trim(),
    type: document.getElementById('competitor-type').value,
    pricing: document.getElementById('competitor-pricing').value.trim(),
    strength: document.getElementById('competitor-strength').value.trim(),
    exploitable_gap: document.getElementById('competitor-gap').value.trim()
  };

  try {
    const { error } = await supabaseClient
      .from('idea_competitors')
      .insert(payload);

    if (error) throw error;
    showToast('Competitor added to landscape!', 'success');
    closeModal('modal-competitor');
    await fetchWorkspaceData();
  } catch (err) {
    showToast('Failed to add competitor: ' + err.message, 'error');
  }
}

async function handleDeleteCompetitor(id) {
  try {
    const { error } = await supabaseClient
      .from('idea_competitors')
      .delete()
      .eq('id', id);

    if (error) throw error;
    showToast('Competitor removed', 'info');
    await fetchWorkspaceData();
  } catch (e) {
    showToast('Error removing competitor: ' + e.message, 'error');
  }
}

// Peer Review Modal & Handler
function openReviewModal(ideaId) {
  const targetId = ideaId || currentIdeaId;
  document.getElementById('review-idea-id').value = targetId;
  const idea = allIdeas.find(i => i.id === targetId);

  if (idea) {
    document.getElementById('review-modal-subtitle').textContent = `Rate "${idea.title}" across the 5 institutional criteria.`;
    // Check if user already submitted a review
    const existing = (idea.reviews || []).find(r => r.reviewer_id === currentUser?.id);
    if (existing) {
      document.getElementById('score-demand').value = existing.score_customer_demand;
      document.getElementById('score-market').value = existing.score_market_potential;
      document.getElementById('score-econ').value = existing.score_unit_economics;
      document.getElementById('score-fit').value = existing.score_team_fit;
      document.getElementById('score-moat').value = existing.score_defensibility;
      document.getElementById('review-comments').value = existing.comments || '';
    } else {
      document.getElementById('score-demand').value = 7;
      document.getElementById('score-market').value = 7;
      document.getElementById('score-econ').value = 7;
      document.getElementById('score-fit').value = 8;
      document.getElementById('score-moat').value = 6;
      document.getElementById('review-comments').value = '';
    }
  }

  updateReviewCalculation();
  openModal('modal-review');
}

function updateReviewCalculation() {
  const demand = parseInt(document.getElementById('score-demand').value, 10);
  const market = parseInt(document.getElementById('score-market').value, 10);
  const econ = parseInt(document.getElementById('score-econ').value, 10);
  const fit = parseInt(document.getElementById('score-fit').value, 10);
  const moat = parseInt(document.getElementById('score-moat').value, 10);

  document.getElementById('val-score-demand').textContent = `${demand} / 10`;
  document.getElementById('val-score-market').textContent = `${market} / 10`;
  document.getElementById('val-score-econ').textContent = `${econ} / 10`;
  document.getElementById('val-score-fit').textContent = `${fit} / 10`;
  document.getElementById('val-score-moat').textContent = `${moat} / 10`;

  // Weights: Demand (30%), Market (20%), Economics (20%), Fit (20%), Moat (10%)
  const weighted = (demand * 0.30) + (market * 0.20) + (econ * 0.20) + (fit * 0.20) + (moat * 0.10);
  document.getElementById('review-weighted-display').textContent = weighted.toFixed(2);
}

async function handleSaveReview(e) {
  e.preventDefault();
  if (!currentUser) return;

  const ideaId = document.getElementById('review-idea-id').value;
  const demand = parseInt(document.getElementById('score-demand').value, 10);
  const market = parseInt(document.getElementById('score-market').value, 10);
  const econ = parseInt(document.getElementById('score-econ').value, 10);
  const fit = parseInt(document.getElementById('score-fit').value, 10);
  const moat = parseInt(document.getElementById('score-moat').value, 10);
  const comments = document.getElementById('review-comments').value.trim();

  const payload = {
    idea_id: ideaId,
    reviewer_id: currentUser.id,
    score_customer_demand: demand,
    score_market_potential: market,
    score_unit_economics: econ,
    score_team_fit: fit,
    score_defensibility: moat,
    comments: comments,
    updated_at: new Date().toISOString()
  };

  try {
    const { error } = await supabaseClient
      .from('peer_reviews')
      .upsert(payload, { onConflict: 'idea_id,reviewer_id' });

    if (error) throw error;
    showToast('Peer review submitted!', 'success');
    closeModal('modal-review');
    await fetchWorkspaceData();
  } catch (err) {
    showToast('Failed to submit review: ' + err.message, 'error');
  }
}

// ==========================================
// AUTHENTICATION HANDLERS
// ==========================================
let authMode = 'login'; // 'login' | 'signup'

function switchAuthTab(mode) {
  authMode = mode;
  const loginTab = document.getElementById('auth-tab-login');
  const signupTab = document.getElementById('auth-tab-signup');
  const nameContainer = document.getElementById('auth-name-container');
  const btnText = document.getElementById('auth-btn-text');
  const passwordHint = document.getElementById('password-hint');

  if (mode === 'login') {
    loginTab.classList.add('text-brand-400', 'border-brand-500');
    loginTab.classList.remove('text-slate-400', 'border-transparent');
    signupTab.classList.remove('text-brand-400', 'border-brand-500');
    signupTab.classList.add('text-slate-400', 'border-transparent');

    nameContainer?.classList.add('hidden');
    passwordHint?.classList.add('hidden');
    if (btnText) btnText.textContent = 'Sign In';
  } else {
    signupTab.classList.add('text-brand-400', 'border-brand-500');
    signupTab.classList.remove('text-slate-400', 'border-transparent');
    loginTab.classList.remove('text-brand-400', 'border-brand-500');
    loginTab.classList.add('text-slate-400', 'border-transparent');

    nameContainer?.classList.remove('hidden');
    passwordHint?.classList.remove('hidden');
    if (btnText) btnText.textContent = 'Create Account';
  }
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const submitBtn = document.getElementById('auth-submit-btn');

  if (!email || !password) return;

  submitBtn.disabled = true;
  submitBtn.classList.add('opacity-70');

  try {
    if (authMode === 'login') {
      const { data, error } = await supabaseClient.auth.signInWithPassword({
        email,
        password
      });

      if (error) throw error;
      showToast('Signed in successfully!', 'success');
    } else {
      const fullName = document.getElementById('auth-name').value.trim() || email.split('@')[0];
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: fullName
          }
        }
      });

      if (error) throw error;

      if (data.session) {
        showToast('Account created & logged in!', 'success');
      } else {
        showToast('Account created! Please check your email to confirm, or sign in.', 'info');
        switchAuthTab('login');
      }
    }
  } catch (err) {
    console.error('Auth error:', err);
    showToast(err.message || 'Authentication error', 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.classList.remove('opacity-70');
  }
}

async function handleSignOut() {
  try {
    await supabaseClient.auth.signOut();
    showToast('Signed out', 'info');
  } catch (err) {
    showToast('Sign out error: ' + err.message, 'error');
  }
}

function showAuthScreen() {
  document.getElementById('view-auth')?.classList.remove('hidden');
  document.getElementById('view-app')?.classList.add('hidden');
}

function showAppShell() {
  document.getElementById('view-auth')?.classList.add('hidden');
  document.getElementById('view-app')?.classList.remove('hidden');
}

// ==========================================
// DEMO TEMPLATE SEEDER
// ==========================================
async function seedSampleIdeasIfEmpty() {
  if (!currentUser) return;

  const sampleIdeas = [
    {
      user_id: currentUser.id,
      title: 'DevPulse.ai',
      tagline: 'Automated SOC2 & HIPAA continuous compliance monitoring for seed-stage engineering teams.',
      status: 'Validating',
      pain_classification: 'Painkiller',
      target_user: 'Lead DevOps / Staff Infrastructure Engineers spending 20+ hours before audits copying screenshot evidence.',
      economic_buyer: 'VP of Engineering / CTO whose enterprise deals are blocked without a SOC2 Type II certificate.',
      current_alternatives: 'Google Drive folders of AWS IAM screenshots, manual spreadsheets, legacy enterprise tools like Vanta charging $15k upfront.',
      switching_friction: 'High initial fear of compliance auditing failures and unfamiliarity with automated evidence collector agents.',
      tam: 12000000000,
      sam: 2400000000,
      som: 18000000,
      why_now: 'Cloud infrastructure APIs and LLM agents now enable deterministic, autonomous read-only audit log verification with zero code modifications.',
      market_catalyst_urls: 'https://techcrunch.com/security, https://gartner.com/compliance-shifts',
      gtm_channels: 'Open-source compliance CLI on GitHub, AWS Marketplace listing, Cold outbound to newly funded Series A founders.',
      moat_types: ['Proprietary Tech/IP', 'Switching Costs'],
      moat_notes: 'Once auditor agents are embedded in CI/CD pipeline, switching costs are virtually 100% as auditors trust the historical tamper-evident log.',
      revenue_mechanism: 'SaaS Subscription',
      arpu: 2400,
      cogs: 240,
      gross_margin_pct: 90,
      ltv: 7200,
      cac: 1200,
      v1_scope: 'One-click AWS IAM & GitHub branch protection auditor script generating a timestamped SOC2 readiness PDF scorecard.',
      v1_weeks_to_launch: 3,
      upfront_capital: 500,
      risks: 'Auditor pushback on automated LLM summaries; requires human-in-the-loop verification signatures.'
    },
    {
      user_id: currentUser.id,
      title: 'VoiceFlow AI Receptionist',
      tagline: 'Ultra-low-latency multilingual AI phone receptionist for local medical clinics & dental offices.',
      status: 'Building',
      pain_classification: 'Painkiller',
      target_user: 'Clinic front-desk office managers overwhelmed by 80+ simultaneous inbound appointment scheduling calls.',
      economic_buyer: 'Managing partner / Doctor clinic owner losing $3,000/mo in missed after-hours patient calls.',
      current_alternatives: 'Human answering service charging $1,200/mo with long hold times and frequent patient data misspellings.',
      switching_friction: 'Phone carrier forwarding hesitation and deep integration required with dental Practice Management Systems.',
      tam: 8500000000,
      sam: 1200000000,
      som: 9000000,
      why_now: 'Sub-400ms voice LLMs (like Gemini Live & WebRTC audio pipelines) make AI voice indistinguishable from a human receptionist.',
      market_catalyst_urls: 'https://news.ycombinator.com, https://healthtech-insights.com',
      gtm_channels: 'Direct local clinic walk-ins, Chamber of Commerce sponsorships, Dental association cold calling with live AI demo link.',
      moat_types: ['Switching Costs', 'Brand/Distribution'],
      moat_notes: 'Deep 2-way sync with legacy HIPAA desktop software; hard for cloud-only competitors to reproduce.',
      revenue_mechanism: 'SaaS Subscription',
      arpu: 3600,
      cogs: 600,
      gross_margin_pct: 83,
      ltv: 10800,
      cac: 1800,
      v1_scope: 'Twilio SIP integration connecting to speech agent with Google Calendar appointment slot booking.',
      v1_weeks_to_launch: 4,
      upfront_capital: 1000,
      risks: 'HIPAA voice recording compliance; emergency call escalation (911 triage).'
    }
  ];

  try {
    for (const item of sampleIdeas) {
      const { data: newIdea, error } = await supabaseClient
        .from('ideas')
        .insert(item)
        .select()
        .single();

      if (error) throw error;

      // Seed competitor
      await supabaseClient.from('idea_competitors').insert({
        idea_id: newIdea.id,
        user_id: currentUser.id,
        name: 'Incumbent Legacy Soft',
        type: 'Direct',
        pricing: '$12,000/yr',
        strength: '10 years brand history',
        exploitable_gap: 'Takes 8 weeks to deploy and lacks modern real-time API sync.'
      });

      // Seed evidence touchpoint
      await supabaseClient.from('evidence_logs').insert({
        idea_id: newIdea.id,
        user_id: currentUser.id,
        touchpoint_type: '1-on-1 Interview',
        respondent_profile: 'Dr. Marcus Vance, Head Dentist at Vance Dental Care (12 chairs)',
        key_takeaways: 'Confirmed they miss 15 calls every weekend. Expressed immediate interest if it connects to Dentrix calendar.',
        has_commitment: true,
        commitment_signals: 'Signed letter of intent for $250/mo beta testing'
      });

      // Seed hypothesis
      await supabaseClient.from('hypotheses').insert({
        idea_id: newIdea.id,
        user_id: currentUser.id,
        assumption: 'Clinic owners will trust AI to reschedule appointments directly into their practice software.',
        status: 'Validated',
        supporting_notes: '3 out of 3 dentists verified during video demo.'
      });

      // Seed sprint log
      await supabaseClient.from('sprint_logs').insert({
        idea_id: newIdea.id,
        user_id: currentUser.id,
        week_start: new Date().toISOString().split('T')[0],
        research_summary: 'Completed 5 customer discovery interviews and built Twilio webhook prototype.',
        blockers: 'Securing test API credentials for legacy desktop software sandbox.',
        next_week_goals: 'Run live test call with 2 pilot clinics.'
      });

      // Seed peer review
      await supabaseClient.from('peer_reviews').insert({
        idea_id: newIdea.id,
        reviewer_id: currentUser.id,
        score_customer_demand: 9,
        score_market_potential: 8,
        score_unit_economics: 9,
        score_team_fit: 8,
        score_defensibility: 7,
        comments: 'Strong hair-on-fire customer pain with clear willingness to pay. Speed to market will determine success!'
      });
    }

    showToast('Demo template ideas added to workspace!', 'success');
    if (window.confetti) window.confetti();
    await fetchWorkspaceData();
  } catch (err) {
    console.error('Seed error:', err);
    showToast('Failed to seed demo data: ' + err.message, 'error');
  }
}

// ==========================================
// UTILITIES & HELPERS
// ==========================================
function setupEventListeners() {
  // ESC key closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ['modal-idea', 'modal-evidence', 'modal-hypothesis', 'modal-sprint', 'modal-review', 'modal-competitor'].forEach(closeModal);
    }
  });
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `p-4 rounded-xl text-xs font-semibold shadow-2xl flex items-center justify-between gap-3 pointer-events-auto transition-all duration-300 transform translate-y-2 opacity-0 border`;

  if (type === 'success') {
    toast.className += ' bg-emerald-950 text-emerald-200 border-emerald-800';
    toast.innerHTML = `<div class="flex items-center gap-2"><i data-lucide="check-circle" class="w-4 h-4 text-emerald-400"></i><span>${escapeHtml(message)}</span></div>`;
  } else if (type === 'error') {
    toast.className += ' bg-rose-950 text-rose-200 border-rose-800';
    toast.innerHTML = `<div class="flex items-center gap-2"><i data-lucide="alert-circle" class="w-4 h-4 text-rose-400"></i><span>${escapeHtml(message)}</span></div>`;
  } else {
    toast.className += ' bg-slate-900 text-slate-200 border-slate-700';
    toast.innerHTML = `<div class="flex items-center gap-2"><i data-lucide="info" class="w-4 h-4 text-brand-400"></i><span>${escapeHtml(message)}</span></div>`;
  }

  container.appendChild(toast);
  initIcons();

  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

function formatCurrency(val) {
  const num = Number(val) || 0;
  if (num >= 1000000000) {
    return '$' + (num / 1000000000).toFixed(1) + 'B';
  }
  if (num >= 1000000) {
    return '$' + (num / 1000000).toFixed(1) + 'M';
  }
  if (num >= 1000) {
    return '$' + (num / 1000).toFixed(0) + 'K';
  }
  return '$' + num.toLocaleString();
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return dateStr;
  }
}

function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
