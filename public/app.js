(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => 'S$' + Math.round(n).toLocaleString('en-SG');
  const TYPE_LABEL = { lend: 'Borrow', sell: 'For sale', free: 'Free' };
  const KIND_LABEL = { list: 'Listed', borrow: 'Borrowed', return: 'Returned', buy: 'Bought', claim: 'Collected', help: 'Request fulfilled' };
  const WANT_LABEL = { any: 'Any way', borrow: 'To borrow', buy: 'To buy', free: 'For free' };
  const ACT_FOR = { lend: 'borrow', sell: 'buy', free: 'claim' };

  let META = null;
  let me = null;
  let filters = { type: '', category: '', q: '', sort: 'newest', available: true };
  let postType = 'lend';
  let pending = null;
  let reqFilters = { category: '', q: '', open: true };
  let offerFor = null;
  let binMode = 'countdown';
  let guideFor = null;
  let matchListing = null;

  // API. Pass a FormData body for uploads and the browser sets the multipart header itself.
  async function api(path, opts = {}) {
    const form = opts.body instanceof FormData;
    const res = await fetch('/api' + path, {
      ...opts,
      headers: form ? {} : { 'Content-Type': 'application/json' },
      body: !opts.body ? undefined : form ? opts.body : JSON.stringify(opts.body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  function toForm(fields, files = []) {
    const fd = new FormData();
    Object.entries(fields).forEach(([k, v]) => fd.append(k, v ?? ''));
    files.forEach(f => fd.append('photos', f));
    return fd;
  }

  // Phone photos are often 4000px+ and several MB. Scale them down before uploading
  // so posting works on mobile data. If the browser can't decode it, send the original.
  async function shrink(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 500e3) return file;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; // transparent PNGs would turn black as JPEG
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
      return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
    } catch (e) { return file; }
  }

  // file input + thumbnails with remove buttons. Keeps its own list so you can add in several goes.
  function photoPicker(inputId, listId) {
    let picked = [];
    const input = $(inputId), list = $(listId);
    function draw() {
      list.querySelectorAll('.thumbp').forEach(el => { URL.revokeObjectURL(el.dataset.url); el.remove(); });
      picked.forEach((f, i) => {
        const url = URL.createObjectURL(f);
        list.insertAdjacentHTML('beforeend', `<div class="thumbp" data-url="${url}"><img src="${url}" alt="">
          <button type="button" data-unpick="${i}" aria-label="Remove photo">&times;</button></div>`);
      });
      list.querySelector('.addpic').hidden = picked.length >= META.maxPhotos;
    }
    input.addEventListener('change', async () => {
      const room = META.maxPhotos - picked.length;
      const chosen = [...input.files];
      if (chosen.length > room) toast(`Up to ${META.maxPhotos} photos per item.`);
      picked = picked.concat(await Promise.all(chosen.slice(0, room).map(shrink)));
      input.value = '';
      draw();
    });
    list.addEventListener('click', e => {
      const b = e.target.closest('[data-unpick]'); if (!b) return;
      picked.splice(Number(b.dataset.unpick), 1); draw();
    });
    return { files: () => picked, clear: () => { picked = []; draw(); } };
  }

  const photoTag = (src, alt, cls = '') => `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async"${cls ? ` class="${cls}"` : ''}>`;

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('on'), 4000);
  }

  // "2d 4h", "3h 12m", "8m 05s"
  function timeLeft(iso) {
    const ms = new Date(iso) - Date.now();
    if (ms <= 0) return 'time\'s up';
    const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  }

  // session
  function saveMe() { try { localStorage.setItem('rlUser', JSON.stringify(me)); } catch (e) {} }
  function loadMe() { try { return JSON.parse(localStorage.getItem('rlUser')); } catch (e) { return null; } }
  function renderWho() {
    $('who').textContent = me ? `${me.name} · ${me.block}` : 'Sign in';
    $('bell').hidden = !me;
    if (!me) $('notes').hidden = true;
  }
  function needLogin() { if (me) return false; $('lErr').textContent = ''; $('loginDlg').showModal(); return true; }

  $('who').onclick = () => { $('lName').value = me ? me.name : ''; $('lErr').textContent = ''; $('loginDlg').showModal(); };
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      me = await api('/login', { method: 'POST', body: { name: $('lName').value, block: $('lBlock').value } });
      seenNotes = null;
      saveMe(); renderWho(); $('loginDlg').close(); toast(`Welcome, ${me.name}`); refresh();
    } catch (err) { $('lErr').textContent = err.message; }
  });
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

  // stats header
  async function renderStats() {
    const s = await api('/stats');
    $('mReuses').textContent = s.totals.reuses.toLocaleString('en-SG');
    $('mSaved').textContent = money(s.totals.saved);
    $('mKg').textContent = s.totals.kg.toLocaleString('en-SG') + ' kg';
    $('mRescued').textContent = s.totals.rescued;
    const max = s.leaderboard[0]?.points || 1;
    const rank = me ? s.leaderboard.findIndex(r => r.block === me.block) + 1 : 0;
    $('lbTitle').textContent = !me ? 'Block leaderboard' : rank === 1 ? 'Your block leads the estate' : `Your block is #${rank} of ${s.leaderboard.length}`;
    const P = META.points;
    $('lbNote').textContent = `Points: list +${P.list}, borrow +${P.borrow}, on-time return +${P.return}, sell +${P.sell}, give away +${P.giveaway}, buy or collect +${P.buy}, rescue something from the bin +${P.rescue} extra, add a wish +${P.request}, fulfil a neighbour's wish +${P.help}.`;
    $('lb').innerHTML = s.leaderboard.map(r => `<div class="lbr${me && r.block === me.block ? ' me' : ''}">
      <span class="n">${esc(r.block)}${me && r.block === me.block ? ' (you)' : ''}</span>
      <div class="bar"><i style="width:${(r.points / max * 100).toFixed(1)}%"></i></div>
      <span class="v">${r.points} pts</span></div>`).join('');
    const umax = s.topUsers[0]?.points || 1;
    $('topUsers').innerHTML = s.topUsers.map(u => `<div class="lbr">
      <span class="n">${esc(u.name)}</span>
      <div class="bar"><i style="width:${(u.points / umax * 100).toFixed(1)}%"></i></div>
      <span class="v">${u.points} pts</span></div>`).join('');
  }

  // marketplace
  function card(l) {
    const mine = me && l.ownerId === me.id;
    const avail = l.status === 'available';
    const leaving = avail && l.expiresAt;
    let status = avail ? esc(l.condition) : l.status === 'on_loan' ? `On loan until ${l.dueDate}` : l.type === 'sell' ? 'Sold' : 'Collected';
    if (leaving) status = `Binned in <b class="cd" data-until="${l.expiresAt}">${timeLeft(l.expiresAt)}</b>`;
    let price = l.type === 'sell'
      ? `<b>${money(l.price)}</b><s>${money(l.newPrice)} new</s><span>save ${money(l.savingVsNew)}</span>`
      : l.type === 'free' ? `<b>Free</b><s>${money(l.newPrice)} new</s>`
      : `<b>Free to borrow</b><span>up to ${l.maxDays} days</span>`;
    let label = { borrow: 'Borrow', buy: 'Buy', claim: leaving ? 'Rescue it' : 'Collect for free' }[ACT_FOR[l.type]];
    if (mine) label = 'Your listing';
    else if (!avail) label = l.status === 'on_loan' ? 'Back soon' : 'Gone';
    const badge = l.rescued ? '<span class="type rescued">Rescued!</span>'
      : leaving ? '<span class="type leaving">Leaving soon</span>'
      : `<span class="type ${l.type}">${TYPE_LABEL[l.type]}</span>`;
    const photos = l.photos || [];
    const pic = photos.length
      ? `<button type="button" class="pic" data-view="${l.id}" aria-label="See photos of ${esc(l.title)}">${photoTag(photos[0], l.title)}
          ${photos.length > 1 ? `<span class="count">1/${photos.length}</span>` : ''}</button>`
      : `<div class="pic none"><span>${esc(l.categoryName)}</span></div>`;
    return `<article class="item listing${avail ? '' : ' gone'}${leaving ? ' leaving' : ''}${l.rescued ? ' saved' : ''}">
      <div class="media">${pic}<div class="badge">${badge}</div></div>
      <div class="body">
        <span class="status">${status}</span>
        <h3>${esc(l.title)}</h3>
        <p class="desc">${esc(l.description)}</p>
        <div class="price">${price}</div>
        <div class="meta"><span>${esc(l.ownerName)}, ${esc(l.block)}</span><span class="hide-sm">${esc(l.categoryName)}</span>${l.timesShared && !l.expiresAt ? `<span class="hide-sm">Shared ${l.timesShared}×</span>` : ''}</div>
        <button class="btn" type="button" data-act="${ACT_FOR[l.type]}" data-id="${l.id}" ${avail && !mine ? '' : 'disabled'}>${label}</button>
      </div>
    </article>`;
  }

  // photo viewer: swipe on phones, arrows/scroll on desktop
  function gallery(photos, title) {
    return `<div class="gallery">${photos.map((p, i) => `<figure>${photoTag(p, `${title}, photo ${i + 1}`)}</figure>`).join('')}</div>
      ${photos.length > 1 ? `<p class="note gcount">${photos.length} photos · swipe to see more</p>` : ''}`;
  }
  async function openPhotos(id) {
    const l = await api('/listings/' + id).catch(() => null);
    if (!l || !l.photos.length) return;
    $('vTitle').textContent = l.title;
    $('vPics').innerHTML = gallery(l.photos, l.title);
    $('viewDlg').showModal();
  }

  async function renderMarket() {
    const p = new URLSearchParams();
    if (filters.type) p.set('type', filters.type);
    if (filters.category) p.set('category', filters.category);
    if (filters.q) p.set('q', filters.q);
    p.set('sort', filters.sort);
    if (filters.available) p.set('available', 'true');
    const list = await api('/listings?' + p);
    $('grid').innerHTML = list.length ? list.map(card).join('')
      : '<div class="empty">Nothing here yet. Try another filter, or post the first one.</div>';
  }

  function setPressed(seg, attr, val) {
    seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset[attr] === val)));
  }
  $('typeSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    filters.type = b.dataset.t; setPressed($('typeSeg'), 't', filters.type); renderMarket();
  });
  let qTimer;
  $('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { filters.q = $('q').value.trim(); renderMarket(); }, 200); });
  $('cat').addEventListener('change', () => { filters.category = $('cat').value; renderMarket(); });
  $('sort').addEventListener('change', () => { filters.sort = $('sort').value; renderMarket(); });
  $('avail').addEventListener('change', () => { filters.available = $('avail').checked; renderMarket(); });

  // borrow / buy / claim
  async function openAction(id, action) {
    if (needLogin()) return;
    const listing = await api('/listings/' + id).catch(() => null);
    if (!listing || listing.status !== 'available') return toast('Sorry, that one has already gone.');
    if (listing.ownerId === me.id) return toast('That one is yours.');
    action = action || ACT_FOR[listing.type];
    pending = { listing, action };
    const kg = META.categories[listing.category]?.kg ?? 1;
    $('aTitle').textContent = listing.title;
    $('aSub').textContent = `From ${listing.ownerName}, ${listing.block} · ${listing.condition}`;
    $('aPics').innerHTML = listing.photos.length ? gallery(listing.photos, listing.title) : '';
    $('aDesc').textContent = listing.description;
    $('aErr').textContent = '';
    $('aDaysF').style.display = action === 'borrow' ? '' : 'none';
    if (action === 'borrow') {
      $('aDays').innerHTML = [1, 2, 3, 7, 14].filter(d => d <= (listing.maxDays || 7))
        .map(d => `<option value="${d}">${d} day${d > 1 ? 's' : ''}</option>`).join('');
    }
    $('aGo').textContent = { borrow: 'Request to borrow', buy: `Buy for ${money(listing.price)}`, claim: listing.expiresAt ? 'Rescue it' : 'Collect for free' }[action];
    $('aSave').innerHTML = `You save <b style="color:var(--ok)">${money(listing.savingVsNew)}</b> compared with buying new, and keep about ${kg} kg out of the bin.`
      + (listing.expiresAt ? ` This one was about to be thrown out, so you get <b>+${META.points.rescue}</b> bonus points.` : '');
    $('actDlg').showModal();
  }

  $('actForm').addEventListener('submit', async e => {
    e.preventDefault();
    const { listing, action } = pending;
    try {
      await api(`/listings/${listing.id}/${action}`, { method: 'POST', body: { userId: me.id, days: Number($('aDays').value) } });
      $('actDlg').close();
      const claimMsg = listing.expiresAt ? `Rescued! Let ${listing.ownerName} know when you're coming for the ${listing.title}.` : `${listing.title} is yours to collect.`;
      toast({ borrow: `Borrowed ${listing.title}. Arrange pickup with ${listing.ownerName}.`, buy: `Bought ${listing.title}. ${listing.ownerName} will be in touch.`, claim: claimMsg }[action]);
      refresh();
    } catch (err) { $('aErr').textContent = err.message; }
  });

  // post
  function syncPostFields() {
    setPressed($('postSeg'), 't', postType);
    $('fPrice').style.display = postType === 'sell' ? '' : 'none';
    $('fDays').style.display = postType === 'lend' ? '' : 'none';
    $('pSubmit').textContent = { lend: 'List for lending', sell: 'List for sale', free: 'List as giveaway' }[postType];
  }
  $('postSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { postType = b.dataset.t; syncPostFields(); } });
  let postPics, binPics; // set up in boot, once META.maxPhotos is known
  $('postForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (needLogin()) return;
    $('pErr').textContent = '';
    const btn = $('pSubmit');
    btn.disabled = true;
    try {
      const l = await api('/listings', { method: 'POST', body: toForm({
        userId: me.id, type: postType, title: $('pTitle').value, category: $('pCat').value,
        condition: $('pCond').value, newPrice: $('pNew').value, price: $('pPrice').value,
        maxDays: $('pDays').value, description: $('pDesc').value
      }, postPics.files()) });
      e.target.reset(); postPics.clear(); syncPostFields();
      toast(l.matchedWishes
        ? `${l.title} is live. It matches ${l.matchedWishes} neighbour wish${l.matchedWishes > 1 ? 'es' : ''}, so they've been told.`
        : `${l.title} is live · +${META.points.list} pts`);
      refresh();
    } catch (err) { $('pErr').textContent = err.message; }
    btn.disabled = false;
  });

  // clearing out: countdown or bin it now
  function syncBin() {
    setPressed($('binChoice'), 'c', binMode);
    $('binCd').style.display = binMode === 'countdown' ? '' : 'none';
    $('bSubmit').textContent = binMode === 'countdown' ? 'Start countdown' : 'Show me where it goes';
  }
  $('binChoice').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { binMode = b.dataset.c; syncBin(); } });

  // where to throw things in the estate
  const BULKY_SPOT = { where: 'Bulky item dump at Blk 300', what: 'Leave it at the bulky waste point at the Blk 300 carpark. Don\'t leave it in the corridor or at the void deck.' };
  const EWASTE_SPOT = { where: 'E-waste bin at Blk 412', what: 'At the void deck, next to the lift lobby. Phones, chargers, batteries, small appliances.' };
  const BLUE_BIN = { where: 'Blue recycling bin downstairs', what: 'Every block has one. Paper, plastic, metal and glass.' };
  const DISPOSAL = {
    furniture: BULKY_SPOT,
    tech: EWASTE_SPOT,
    clothing: { where: 'Clothes recycling bin at Blk 410', what: 'At the void deck. Clothes, shoes and bags, bagged up.' },
    books: { where: 'Blue recycling bin downstairs', what: 'Books and magazines go in with the paper.' },
    kids: { where: 'Donation corner at Blk 415', what: 'At the void deck. Toys and baby things in working condition.' },
    kitchen: BLUE_BIN, tools: BLUE_BIN, outdoor: BLUE_BIN, party: BLUE_BIN
  };
  function disposalSteps(category, plug, bulky) {
    if (bulky) return [BULKY_SPOT];
    if (plug) return [EWASTE_SPOT];
    return [DISPOSAL[category] || BLUE_BIN];
  }
  function guideHtml(steps) {
    return steps.map(s => `<li><b>${esc(s.where)}</b><span>${esc(s.what)}</span></li>`).join('');
  }

  $('binForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('bErr').textContent = '';
    const title = $('bTitle').value.trim();
    const category = $('bCat').value, plug = $('bPlug').checked, bulky = $('bBulky').checked;

    if (binMode === 'now') {
      const steps = disposalSteps(category, plug, bulky);
      $('guideTitle').textContent = title ? `Where your ${title.toLowerCase()} goes` : 'Where it goes';
      $('guide').innerHTML = guideHtml(steps);
      $('guideBox').hidden = false;
      $('guideBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    if (needLogin()) return;
    const btn = $('bSubmit');
    btn.disabled = true;
    try {
      const l = await api('/listings', { method: 'POST', body: toForm({
        userId: me.id, type: 'free', title, category, condition: $('bCond').value,
        newPrice: $('bNew').value, description: $('bDesc').value,
        hours: $('bHours').value, plug, bulky
      }, binPics.files()) });
      e.target.reset(); binPics.clear(); syncBin(); $('guideBox').hidden = true;
      toast(`Countdown started for ${l.title}. Your neighbours have been alerted.`);
      refresh();
    } catch (err) { $('bErr').textContent = err.message; }
    btn.disabled = false;
  });

  async function renderLeaving() {
    const list = (await api('/listings?type=free&available=true')).filter(l => l.expiresAt);
    $('leaving').innerHTML = list.length ? list.map(card).join('')
      : '<div class="empty">Nothing on the countdown right now.</div>';
  }

  async function openGuide(listingId) {
    const a = await api(`/users/${me.id}/activity`);
    const l = a.mine.find(x => x.id === Number(listingId));
    if (!l) return toast('That listing is gone.');
    guideFor = l;
    $('gTitle').textContent = `Getting rid of your ${l.title}`;
    $('gSub').textContent = l.status === 'expired' ? 'Nobody claimed it in time. Here is the right way to throw it out.' : 'If nobody wants it, here is where it should go.';
    $('gList').innerHTML = guideHtml(disposalSteps(l.category, l.plug, l.bulky));
    $('gExtend').hidden = !l.expiresAt;
    $('guideDlg').showModal();
  }
  $('gExtend').onclick = async () => {
    try {
      await api(`/listings/${guideFor.id}/extend`, { method: 'POST', body: { userId: me.id } });
      $('guideDlg').close(); toast(`${guideFor.title} is back up for another 24 hours`); refresh();
    } catch (err) { toast(err.message); }
  };
  $('gRemove').onclick = async () => {
    try {
      await api(`/listings/${guideFor.id}`, { method: 'DELETE', body: { userId: me.id } });
      $('guideDlg').close(); toast('Removed. Thanks for throwing it out the right way.'); refresh();
    } catch (err) { toast(err.message); }
  };

  // wishlist
  function reqCard(r) {
    const mine = me && r.requesterId === me.id;
    const offered = me && r.offers.some(o => o.userId === me.id);
    const open = r.status === 'open';
    const status = open ? (r.neededBy ? `Needed by ${r.neededBy}` : 'Open') : `Fulfilled by ${r.helperName}`;
    const budget = r.budget ? `<b>Up to ${money(r.budget)}</b>` : `<b>${r.want === 'borrow' ? 'Borrow' : r.want === 'free' ? 'Free' : 'Any offer'}</b>`;
    let label = 'I can help';
    if (mine) label = 'Your wish';
    else if (!open) label = 'Fulfilled';
    else if (offered) label = 'Offer sent';
    return `<article class="item${open ? '' : ' gone'}">
      <div class="itop"><span class="type want">${WANT_LABEL[r.want] || 'Wanted'}</span><span class="status">${esc(status)}</span></div>
      <h3>${esc(r.title)}</h3>
      <p class="desc">${esc(r.description)}</p>
      <div class="price">${budget}${r.offers.length ? `<span>${r.offers.length} offer${r.offers.length > 1 ? 's' : ''}</span>` : ''}</div>
      <div class="meta"><span>${esc(r.requesterName)}, ${esc(r.block)}</span><span>${esc(r.categoryName)}</span></div>
      <button class="btn" type="button" data-offer="${r.id}" ${open && !mine && !offered ? '' : 'disabled'}>${label}</button>
    </article>`;
  }

  async function renderRequests() {
    const p = new URLSearchParams();
    if (reqFilters.category) p.set('category', reqFilters.category);
    if (reqFilters.q) p.set('q', reqFilters.q);
    if (reqFilters.open) p.set('open', 'true');
    const list = await api('/requests?' + p);
    $('reqGrid').innerHTML = list.length ? list.map(reqCard).join('')
      : '<div class="empty">Nobody is looking for anything yet. Add the first wish.</div>';

    if (!me) { $('myReqs').innerHTML = '<div class="empty">Sign in to see your wishes.</div>'; return; }
    const mine = await api(`/requests?requesterId=${me.id}`);
    $('myReqs').innerHTML = mine.length ? mine.map(r => {
      const open = r.status === 'open';
      const summary = open ? `Open · ${r.offers.length} offer${r.offers.length === 1 ? '' : 's'}${r.matches.length ? ` · ${r.matches.length} match${r.matches.length > 1 ? 'es' : ''}` : ''}` : `Fulfilled by ${esc(r.helperName)}`;
      const matches = open ? r.matches.map(l => `<div class="offer match"><div><b>Match: ${esc(l.title)}</b>
        <small>${TYPE_LABEL[l.type]}${l.type === 'sell' ? ' ' + money(l.price) : ''} · ${esc(l.ownerName)}, ${esc(l.block)}</small></div>
        <button class="btn" data-act="${ACT_FOR[l.type]}" data-id="${l.id}">View</button></div>`).join('') : '';
      const offers = open ? r.offers.map(o => `<div class="offer"><div><b>${esc(o.name)}, ${esc(o.block)}</b><small>${esc(o.message)}</small></div>
        <button class="btn" data-accept="${r.id}" data-helper="${o.userId}">Accept</button></div>`).join('') : '';
      return `<div class="li req"><div><b>${esc(r.title)}</b><small>${summary}</small>${matches}${offers}</div>
        <button class="btn alt" data-close-req="${r.id}">${open ? 'Close' : 'Remove'}</button></div>`;
    }).join('') : '<div class="empty">Your wishlist is empty.</div>';
  }

  let rqTimer;
  $('rq').addEventListener('input', () => { clearTimeout(rqTimer); rqTimer = setTimeout(() => { reqFilters.q = $('rq').value.trim(); renderRequests(); }, 200); });
  $('rCatF').addEventListener('change', () => { reqFilters.category = $('rCatF').value; renderRequests(); });
  $('rOpen').addEventListener('change', () => { reqFilters.open = $('rOpen').checked; renderRequests(); });
  const syncReqFields = () => { $('fBudget').style.display = ['buy', 'any'].includes($('rWant').value) ? '' : 'none'; };
  $('rWant').addEventListener('change', syncReqFields);

  $('reqForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (needLogin()) return;
    $('rErr').textContent = '';
    try {
      const r = await api('/requests', { method: 'POST', body: {
        userId: me.id, title: $('rTitle').value, category: $('rCat').value, want: $('rWant').value,
        budget: Number($('rBudget').value), neededBy: $('rBy').value, description: $('rDesc').value
      } });
      e.target.reset(); syncReqFields();
      if (!r.matches.length) toast(`Added ${r.title} to your wishlist. We'll tell you when something turns up.`);
      refresh(); // a match shows up as a pop-up through the alerts
    } catch (err) { $('rErr').textContent = err.message; }
  });

  $('reqGrid').addEventListener('click', async e => {
    const b = e.target.closest('button[data-offer]'); if (!b || needLogin()) return;
    const list = await api('/requests');
    offerFor = list.find(r => r.id === Number(b.dataset.offer));
    if (!offerFor) return;
    $('oTitle').textContent = offerFor.title;
    $('oSub').textContent = `Wished for by ${offerFor.requesterName}, ${offerFor.block}. Helping earns you +${META.points.help} pts if they accept.`;
    $('oMsg').value = ''; $('oErr').textContent = '';
    $('offerDlg').showModal();
  });

  $('offerForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api(`/requests/${offerFor.id}/offer`, { method: 'POST', body: { userId: me.id, message: $('oMsg').value } });
      $('offerDlg').close();
      toast(`Offer sent to ${offerFor.requesterName}`);
      refresh();
    } catch (err) { $('oErr').textContent = err.message; }
  });

  // alerts
  let seenNotes = null; // ids already shown this session
  let polling = false;
  async function pollNotes() {
    if (!me || polling) return;
    polling = true;
    let list;
    try { list = await api(`/notifications?userId=${me.id}`); } finally { polling = false; }
    const unread = list.filter(n => !n.read);
    $('bellN').textContent = unread.length ? unread.length : '';
    $('bell').classList.toggle('hot', unread.length > 0);
    renderNotes(list);

    const first = seenNotes === null;
    if (first) seenNotes = new Set();
    const fresh = unread.filter(n => !seenNotes.has(n.id));
    fresh.forEach(n => seenNotes.add(n.id));
    // on first load only pop the newest match, so a pile of old alerts doesn't spam you
    const toShow = first ? fresh.filter(n => n.kind === 'match').slice(0, 1) : fresh;
    const match = toShow.find(n => n.kind === 'match');
    if (match) showMatch(match);
    else if (toShow.length) toast(toShow[0].text);
  }

  function renderNotes(list) {
    $('notes').innerHTML = list.length ? list.map(n => `<button type="button" class="note-i${n.read ? '' : ' new'}" data-note="${n.id}" data-kind="${n.kind}" data-listing="${n.listingId || ''}">
      <span>${esc(n.text)}</span><small>${new Date(n.at).toLocaleString('en-SG', { dateStyle: 'medium', timeStyle: 'short' })}</small></button>`).join('')
      : '<p class="note">No alerts yet.</p>';
  }

  $('bell').onclick = async () => {
    const open = $('notes').hidden;
    $('notes').hidden = !open;
    $('bell').setAttribute('aria-expanded', String(open));
    if (open && $('bellN').textContent) {
      await api('/notifications/read', { method: 'POST', body: { userId: me.id } });
      $('bellN').textContent = ''; $('bell').classList.remove('hot');
    }
  };
  document.addEventListener('click', e => {
    if (!$('notes').hidden && !e.target.closest('.bellwrap')) { $('notes').hidden = true; $('bell').setAttribute('aria-expanded', 'false'); }
  });
  $('notes').addEventListener('click', e => {
    const n = e.target.closest('[data-note]'); if (!n) return;
    $('notes').hidden = true;
    const id = n.dataset.listing;
    if (!id) { location.hash = n.dataset.kind === 'offer' ? '#requests' : '#activity'; return; }
    if (n.dataset.kind === 'expired') openGuide(id);
    else if (n.dataset.kind === 'match' || n.dataset.kind === 'leaving') openAction(id);
    else location.hash = '#activity';
  });

  async function showMatch(n) {
    const l = await api('/listings/' + n.listingId).catch(() => null);
    if (!l || l.status !== 'available') return toast(n.text);
    matchListing = l;
    $('mTitle').textContent = `Someone has a ${l.title}`;
    $('mText').textContent = n.text;
    $('mCard').innerHTML = card(l).replace(/<button class="btn"[^>]*data-act[\s\S]*?<\/button>/, '');
    $('matchDlg').showModal();
  }
  $('mGo').onclick = () => { $('matchDlg').close(); openAction(matchListing.id); };

  // my activity
  function mineStatus(l) {
    if (l.status === 'available') return l.expiresAt ? `Binned in <b class="cd" data-until="${l.expiresAt}">${timeLeft(l.expiresAt)}</b>` : 'Available';
    if (l.status === 'expired') return '<span class="warn">Nobody claimed it</span>';
    if (l.status === 'on_loan') return `With ${esc(l.borrowerName)} until ${l.dueDate}`;
    return (l.rescued ? 'Rescued by ' : 'Gone to ') + esc(l.borrowerName);
  }
  function mineButtons(l) {
    if (l.status === 'on_loan') return `<button class="btn alt" data-ret="${l.id}">Mark returned</button>`;
    if (l.status === 'expired') return `<button class="btn" data-guide="${l.id}">What now?</button>`;
    const addPic = l.photos.length < META.maxPhotos ? `<button class="btn alt" data-addpic="${l.id}">Add photo</button>` : '';
    if (l.status === 'available') return `<span class="btns">${addPic}${l.expiresAt ? `<button class="btn alt" data-guide="${l.id}">Disposal tips</button>` : ''}<button class="btn alt" data-del="${l.id}">Remove</button></span>`;
    return '';
  }

  const thumb = l => l.photos.length
    ? `<button type="button" class="thumb" data-view="${l.id}" aria-label="See photos">${photoTag(l.photos[0], '')}</button>`
    : `<span class="thumb none" aria-hidden="true">${esc(l.categoryName.slice(0, 1))}</span>`;

  // adding photos to something already listed, from "Your listings"
  let picFor = null;
  $('morePics').addEventListener('change', async () => {
    const files = await Promise.all([...$('morePics').files].map(shrink));
    $('morePics').value = '';
    if (!files.length || !picFor) return;
    try {
      await api(`/listings/${picFor}/photos`, { method: 'POST', body: toForm({ userId: me.id }, files) });
      toast('Photo added'); refresh();
    } catch (err) { toast(err.message); }
  });

  async function renderActivity() {
    if (!me) {
      const msg = '<div class="empty">Sign in to see your items and impact.</div>';
      $('mine').innerHTML = msg; $('borrowing').innerHTML = msg; $('history').innerHTML = ''; $('impact').innerHTML = '';
      return;
    }
    const a = await api(`/users/${me.id}/activity`);
    me.points = a.user.points; saveMe();
    $('mine').innerHTML = a.mine.length ? a.mine.map(l => `<div class="li thumbed">${thumb(l)}<div><b>${esc(l.title)}</b>
      <small>${l.expiresAt ? 'Clearing out' : TYPE_LABEL[l.type]} · ${mineStatus(l)}</small></div>${mineButtons(l)}</div>`).join('')
      : '<div class="empty">You have not posted anything yet.</div>';
    $('borrowing').innerHTML = a.borrowing.length ? a.borrowing.map(l => `<div class="li thumbed">${thumb(l)}<div><b>${esc(l.title)}</b>
      <small>From ${esc(l.ownerName)}, ${esc(l.block)} · due ${l.dueDate}</small></div>
      <button class="btn" data-ret="${l.id}">Return</button></div>`).join('')
      : '<div class="empty">Nothing borrowed right now.</div>';
    $('history').innerHTML = a.history.length ? a.history.slice(0, 10).map(t => `<div class="li"><div>
      <b>${t.rescued ? 'Rescued' : KIND_LABEL[t.kind] || t.kind}: ${esc(t.title)}</b><small>${new Date(t.at).toLocaleString('en-SG', { dateStyle: 'medium', timeStyle: 'short' })}</small></div>
      ${t.saved ? `<small>saved ${money(t.saved)}</small>` : ''}</div>`).join('')
      : '<div class="empty">No activity yet.</div>';
    $('impact').innerHTML = [
      ['Points', a.user.points], ['Money saved', money(a.impact.saved)],
      ['Waste avoided', a.impact.kg + ' kg'], ['Earned from selling', money(a.impact.earned)],
      ['Items listed', a.mine.length]
    ].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
  }

  document.addEventListener('click', async e => {
    const act = e.target.closest('button[data-act]');
    if (act) { if (act.closest('#matchDlg')) return; return openAction(act.dataset.id, act.dataset.act); }
    const view = e.target.closest('[data-view]');
    if (view) return openPhotos(view.dataset.view);
    const addPic = e.target.closest('[data-addpic]');
    if (addPic) { picFor = addPic.dataset.addpic; return $('morePics').click(); }
    const g = e.target.closest('[data-guide]');
    if (g) return openGuide(g.dataset.guide);
    const r = e.target.closest('[data-ret]'), d = e.target.closest('[data-del]');
    const acc = e.target.closest('[data-accept]'), cr = e.target.closest('[data-close-req]');
    try {
      if (acc) { await api(`/requests/${acc.dataset.accept}/accept`, { method: 'POST', body: { userId: me.id, helperId: Number(acc.dataset.helper) } }); toast('Offer accepted. Arrange the handover with your neighbour.'); refresh(); }
      if (cr) { await api(`/requests/${cr.dataset.closeReq}`, { method: 'DELETE', body: { userId: me.id } }); toast('Wish closed'); refresh(); }
      if (r) { await api(`/listings/${r.dataset.ret}/return`, { method: 'POST', body: { userId: me.id } }); toast('Marked as returned'); refresh(); }
      if (d) { await api(`/listings/${d.dataset.del}`, { method: 'DELETE', body: { userId: me.id } }); toast('Listing removed'); refresh(); }
    } catch (err) { toast(err.message); }
  });

  $('reset').onclick = async () => {
    if (!confirm('Wipe everything and load the sample data again?')) return;
    await api('/reset', { method: 'POST' });
    me = null; seenNotes = null;
    try { localStorage.removeItem('rlUser'); } catch (e) {}
    renderWho(); toast('Data reset'); refresh();
  };

  // tick the countdowns every second, and reload once one runs out
  setInterval(() => {
    let ranOut = false;
    document.querySelectorAll('.cd[data-until]').forEach(el => {
      el.textContent = timeLeft(el.dataset.until);
      if (new Date(el.dataset.until) <= Date.now()) { ranOut = true; el.removeAttribute('data-until'); }
    });
    if (ranOut) refresh();
  }, 1000);
  setInterval(() => { pollNotes().catch(() => {}); }, 8000);

  // routing
  const VIEWS = ['market', 'clear', 'requests', 'post', 'activity', 'blocks'];
  function route() {
    const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'market';
    document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
    document.querySelectorAll('nav a').forEach(a => a.dataset.v === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
    // on phones the tabs scroll sideways, so keep the current one in view
    document.querySelector('nav a[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  addEventListener('hashchange', route);

  function refresh() {
    return Promise.all([renderStats(), renderMarket(), renderLeaving(), renderRequests(), renderActivity(), pollNotes()])
      .catch(err => toast(err.message));
  }

  // boot
  (async () => {
    route();
    META = await api('/meta');
    const catOpts = Object.entries(META.categories).map(([k, c]) => `<option value="${k}">${esc(c.name)}</option>`).join('');
    $('cat').insertAdjacentHTML('beforeend', catOpts);
    $('pCat').innerHTML = catOpts;
    $('bCat').innerHTML = catOpts;
    $('rCat').innerHTML = catOpts;
    $('rCatF').insertAdjacentHTML('beforeend', catOpts);
    const condOpts = META.conditions.map(c => `<option${c === 'Good' ? ' selected' : ''}>${esc(c)}</option>`).join('');
    $('pCond').innerHTML = condOpts;
    $('bCond').innerHTML = condOpts;
    $('bHours').innerHTML = META.countdownHours.map(h => `<option value="${h}"${h === 48 ? ' selected' : ''}>${h < 24 ? h + ' hours' : h / 24 + (h > 24 ? ' days' : ' day')}</option>`).join('');
    $('lBlock').innerHTML = META.blocks.map(b => `<option>${esc(b)}</option>`).join('');
    const saved = loadMe();
    if (saved) {
      const users = await api('/users');
      me = users.find(u => u.id === saved.id) || null;
    }
    postPics = photoPicker('pPhotos', 'pPics');
    binPics = photoPicker('bPhotos', 'bPics');
    $('reset').hidden = !META.canReset;
    renderWho(); syncPostFields(); syncBin(); refresh();
  })();
})();
