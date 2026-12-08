/* ==========================================================================
   Tiyin Fluid Gesture Engine (aiforui.dev/skills/gestures · emilkowalski/skills)
   - 1:1 Pointer Tracking with Pointer Capture
   - Multi-touch protection (ignores secondary pointers mid-gesture)
   - Rubber-band damping past bounds: (d * dim * factor) / (dim + d * factor)
   - Velocity-based momentum commits & dismissal (velocity > 0.11 px/ms)
   - Connected real-time interpolation across stacked cards & sheet backdrop
   ========================================================================== */

(function (global) {
  'use strict';

  const VELOCITY_DISMISS_THRESHOLD = 0.11; // px/ms

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function lerp(start, end, t) {
    return start + (end - start) * clamp(t, 0, 1);
  }

  function rubberBand(distance, dimension, factor = 0.55) {
    if (!Number.isFinite(distance) || !Number.isFinite(dimension) || dimension <= 0) {
      return 0;
    }
    const abs = Math.abs(distance);
    const f = clamp(factor, 0.05, 1.0);
    const damped = (abs * dimension * f) / (dimension + abs * f);
    return distance < 0 ? -damped : damped;
  }

  function shouldCommitByMomentum(distance, distanceThreshold, velocityPxPerMs) {
    return (
      Math.abs(distance) >= distanceThreshold ||
      Math.abs(velocityPxPerMs) > VELOCITY_DISMISS_THRESHOLD
    );
  }

  function attachCardStackGestures({ pocketEl, onNext, onPrev, onTapActive }) {
    if (!pocketEl) return () => {};

    let activePointerId = null;
    let startX = 0;
    let startY = 0;
    let deltaX = 0;
    let startTime = 0;
    let lastX = 0;
    let lastTime = 0;
    let instantVelocity = 0;
    let lockedAxis = null; // null | 'x' | 'y'
    let movedDistance = 0;
    let suppressClickUntil = 0;
    let downTarget = null;

    function getStackNodes() {
      return {
        front: pocketEl.querySelector('.stacked-card-item[data-depth="0"]'),
        mid: pocketEl.querySelector('.stacked-card-item[data-depth="1"]'),
        back: pocketEl.querySelector('.stacked-card-item[data-depth="2"]')
      };
    }

    function clearDragStyles() {
      pocketEl.querySelectorAll('.stacked-card-item').forEach((el) => {
        el.classList.remove('is-dragging');
        el.style.transform = '';
        el.style.opacity = '';
      });
    }

    function applyConnectedTransforms(dx) {
      const { front, mid, back } = getStackNodes();
      const cardWidth = (front && front.offsetWidth) || 348;
      const effectiveDx = Math.abs(dx) > cardWidth * 0.5
        ? (dx > 0 ? cardWidth * 0.5 : -cardWidth * 0.5) + rubberBand(dx - (dx > 0 ? cardWidth * 0.5 : -cardWidth * 0.5), cardWidth, 0.45)
        : dx;

      const progress = clamp(Math.abs(effectiveDx) / 140, 0, 1);

      if (front) {
        front.classList.add('is-dragging');
        const rot = clamp(effectiveDx * 0.038, -8, 8);
        const scale = lerp(1, 0.97, progress * 0.5);
        front.style.transform = `translate3d(${effectiveDx.toFixed(1)}px, 36px, 0) scale(${scale.toFixed(4)}) rotate(${rot.toFixed(2)}deg)`;
      }

      if (mid) {
        mid.classList.add('is-dragging');
        const midY = lerp(16, 36, progress);
        const midScale = lerp(0.971, 1.0, progress);
        const midOpacity = lerp(0.97, 1.0, progress);
        mid.style.transform = `translate3d(0, ${midY.toFixed(1)}px, 0) scale(${midScale.toFixed(4)})`;
        mid.style.opacity = midOpacity.toFixed(3);
      }

      if (back) {
        back.classList.add('is-dragging');
        const backY = lerp(0, 16, progress);
        const backScale = lerp(0.931, 0.971, progress);
        const backOpacity = lerp(0.92, 0.97, progress);
        back.style.transform = `translate3d(0, ${backY.toFixed(1)}px, 0) scale(${backScale.toFixed(4)})`;
        back.style.opacity = backOpacity.toFixed(3);
      }
    }

    function onPointerDown(e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (activePointerId !== null) return; // Multi-touch protection

      activePointerId = e.pointerId;
      downTarget = e.target;
      startX = e.clientX;
      startY = e.clientY;
      lastX = e.clientX;
      deltaX = 0;
      movedDistance = 0;
      instantVelocity = 0;
      lockedAxis = null;
      startTime = performance.now();
      lastTime = startTime;

      if (typeof pocketEl.setPointerCapture === 'function') {
        try {
          pocketEl.setPointerCapture(e.pointerId);
        } catch (_err) {}
      }
    }

    function onPointerMove(e) {
      if (e.pointerId !== activePointerId) return;

      const rawDx = e.clientX - startX;
      const rawDy = e.clientY - startY;
      movedDistance = Math.max(movedDistance, Math.hypot(rawDx, rawDy));

      if (!lockedAxis) {
        if (movedDistance < 6) return;
        if (Math.abs(rawDy) > Math.abs(rawDx) * 1.15) {
          lockedAxis = 'y';
          activePointerId = null;
          clearDragStyles();
          return;
        }
        lockedAxis = 'x';
      }

      if (lockedAxis !== 'x') return;

      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      instantVelocity = (e.clientX - lastX) / dt;
      lastX = e.clientX;
      lastTime = now;
      deltaX = rawDx;

      applyConnectedTransforms(deltaX);
    }

    function finishPointer(e, cancelled) {
      if (e.pointerId !== activePointerId) return;
      if (typeof pocketEl.releasePointerCapture === 'function') {
        try {
          pocketEl.releasePointerCapture(e.pointerId);
        } catch (_err) {}
      }

      const wasHorizontal = lockedAxis === 'x';
      const dx = deltaX;
      const tapTarget = downTarget;
      const elapsed = Math.max(1, performance.now() - startTime);
      const overallVelocity = dx / elapsed;
      const effectiveVelocity = Math.abs(instantVelocity) > Math.abs(overallVelocity)
        ? instantVelocity
        : overallVelocity;

      activePointerId = null;
      downTarget = null;
      lockedAxis = null;
      deltaX = 0;

      clearDragStyles();

      if (wasHorizontal && movedDistance > 8) {
        suppressClickUntil = performance.now() + 260;
      }

      if (cancelled || !wasHorizontal) {
        if (!cancelled && movedDistance <= 8 && typeof onTapActive === 'function') {
          suppressClickUntil = performance.now() + 260;
          onTapActive(tapTarget);
        }
        return;
      }

      if (shouldCommitByMomentum(dx, 48, effectiveVelocity)) {
        if (dx < 0 && typeof onNext === 'function') {
          onNext();
        } else if (dx > 0 && typeof onPrev === 'function') {
          onPrev();
        }
      }
    }

    function onClickCapture(e) {
      if (performance.now() < suppressClickUntil) {
        e.stopPropagation();
        e.preventDefault();
      }
    }

    const onPointerUp = (e) => finishPointer(e, false);
    const onPointerCancel = (e) => finishPointer(e, true);

    pocketEl.addEventListener('pointerdown', onPointerDown);
    pocketEl.addEventListener('pointermove', onPointerMove);
    pocketEl.addEventListener('pointerup', onPointerUp);
    pocketEl.addEventListener('pointercancel', onPointerCancel);
    pocketEl.addEventListener('click', onClickCapture, true);

    return () => {
      clearDragStyles();
      pocketEl.removeEventListener('pointerdown', onPointerDown);
      pocketEl.removeEventListener('pointermove', onPointerMove);
      pocketEl.removeEventListener('pointerup', onPointerUp);
      pocketEl.removeEventListener('pointercancel', onPointerCancel);
      pocketEl.removeEventListener('click', onClickCapture, true);
    };
  }

  function attachBottomSheetGestures({ backdropEl, sheetEl, onDismiss }) {
    if (!backdropEl || !sheetEl) return () => {};

    let activePointerId = null;
    let startY = 0;
    let deltaY = 0;
    let startTime = 0;
    let lastY = 0;
    let lastTime = 0;
    let instantVelocity = 0;
    let isDragging = false;
    let startedOnHandle = false;

    function canStartDragFromTarget(target) {
      if (!target || !(target instanceof Element)) return false;
      if (target.closest('button, input, textarea, select, a')) return false;
      if (target.closest('.sheet-drag-handle, .sheet-title-row')) return true;
      return sheetEl.scrollTop <= 0;
    }

    function resetSheetVisuals() {
      sheetEl.classList.remove('is-dragging');
      sheetEl.style.transform = '';
      backdropEl.classList.remove('is-dragging');
      backdropEl.style.backgroundColor = '';
    }

    function onPointerDown(e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (activePointerId !== null) return; // Multi-touch protection
      if (!canStartDragFromTarget(e.target)) return;

      activePointerId = e.pointerId;
      startedOnHandle = Boolean(
        e.target instanceof Element && e.target.closest('.sheet-drag-handle, .sheet-title-row')
      );
      startY = e.clientY;
      lastY = e.clientY;
      deltaY = 0;
      isDragging = false;
      instantVelocity = 0;
      startTime = performance.now();
      lastTime = startTime;

      if (typeof sheetEl.setPointerCapture === 'function') {
        try {
          sheetEl.setPointerCapture(e.pointerId);
        } catch (_err) {}
      }
    }

    function onPointerMove(e) {
      if (e.pointerId !== activePointerId) return;
      const rawDy = e.clientY - startY;

      if (!isDragging) {
        if (Math.abs(rawDy) < 5) return;
        // If user is scrolling down content inside sheet (swiping up while scrollable), bail
        if (rawDy < 0 && sheetEl.scrollHeight > sheetEl.clientHeight && !startedOnHandle) {
          if (typeof sheetEl.releasePointerCapture === 'function') {
            try {
              sheetEl.releasePointerCapture(e.pointerId);
            } catch (_err) {}
          }
          activePointerId = null;
          startedOnHandle = false;
          return;
        }
        isDragging = true;
        sheetEl.classList.add('is-dragging');
        backdropEl.classList.add('is-dragging');
      }

      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      instantVelocity = (e.clientY - lastY) / dt;
      lastY = e.clientY;
      lastTime = now;
      deltaY = rawDy;

      const sheetHeight = Math.max(sheetEl.offsetHeight || 360, 200);
      const renderedY = rawDy < 0 ? rubberBand(rawDy, 160, 0.32) : rawDy;
      sheetEl.style.transform = `translate3d(0, ${renderedY.toFixed(1)}px, 0)`;

      // Connected backdrop opacity animation
      const progress = clamp(Math.max(0, rawDy) / sheetHeight, 0, 1);
      const alpha = 0.45 * (1 - progress);
      backdropEl.style.backgroundColor = `rgba(0, 0, 0, ${alpha.toFixed(3)})`;
    }

    function finishDrag(e, cancelled) {
      if (e.pointerId !== activePointerId) return;
      if (typeof sheetEl.releasePointerCapture === 'function') {
        try {
          sheetEl.releasePointerCapture(e.pointerId);
        } catch (_err) {}
      }

      const wasDragging = isDragging;
      const dy = deltaY;
      const elapsed = Math.max(1, performance.now() - startTime);
      const overallVelocity = dy / elapsed;
      const velocity = Math.abs(instantVelocity) > Math.abs(overallVelocity)
        ? instantVelocity
        : overallVelocity;

      activePointerId = null;
      startedOnHandle = false;
      isDragging = false;
      deltaY = 0;

      if (!wasDragging) return;

      const sheetHeight = Math.max(sheetEl.offsetHeight || 360, 200);
      const shouldDismiss = !cancelled && dy > 16 && shouldCommitByMomentum(dy, sheetHeight * 0.28, Math.max(0, velocity));

      resetSheetVisuals();

      if (shouldDismiss && typeof onDismiss === 'function') {
        onDismiss();
      }
    }

    const onPointerUp = (e) => finishDrag(e, false);
    const onPointerCancel = (e) => finishDrag(e, true);

    sheetEl.addEventListener('pointerdown', onPointerDown);
    sheetEl.addEventListener('pointermove', onPointerMove);
    sheetEl.addEventListener('pointerup', onPointerUp);
    sheetEl.addEventListener('pointercancel', onPointerCancel);

    return () => {
      resetSheetVisuals();
      sheetEl.removeEventListener('pointerdown', onPointerDown);
      sheetEl.removeEventListener('pointermove', onPointerMove);
      sheetEl.removeEventListener('pointerup', onPointerUp);
      sheetEl.removeEventListener('pointercancel', onPointerCancel);
    };
  }

  function attachSwipeToDismiss({ el, axis = 'y', direction = -1, onDismiss }) {
    if (!el) return () => {};

    let activePointerId = null;
    let startPos = 0;
    let delta = 0;
    let startTime = 0;
    let lastPos = 0;
    let lastTime = 0;
    let instantVelocity = 0;
    let isDragging = false;

    function resetStyles() {
      el.classList.remove('is-dragging');
      el.style.transform = '';
      el.style.opacity = '';
    }

    function getCoord(e) {
      return axis === 'x' ? e.clientX : e.clientY;
    }

    function onPointerDown(e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (activePointerId !== null) return;
      activePointerId = e.pointerId;
      startPos = getCoord(e);
      lastPos = startPos;
      delta = 0;
      isDragging = false;
      instantVelocity = 0;
      startTime = performance.now();
      lastTime = startTime;
      if (typeof el.setPointerCapture === 'function') {
        try {
          el.setPointerCapture(e.pointerId);
        } catch (_err) {}
      }
    }

    function onPointerMove(e) {
      if (e.pointerId !== activePointerId) return;
      const pos = getCoord(e);
      const rawDelta = pos - startPos;
      if (!isDragging && Math.abs(rawDelta) < 4) return;
      if (!isDragging) {
        isDragging = true;
        el.classList.add('is-dragging');
      }

      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      instantVelocity = (pos - lastPos) / dt;
      lastPos = pos;
      lastTime = now;
      delta = rawDelta;

      const alongDismissDir = rawDelta * direction > 0;
      const rendered = alongDismissDir ? rawDelta : rubberBand(rawDelta, 120, 0.3);
      const dim = axis === 'x' ? Math.max(el.offsetWidth || 240, 120) : Math.max(el.offsetHeight || 60, 48);
      const progress = alongDismissDir ? clamp(Math.abs(rawDelta) / (dim * 1.4), 0, 1) : 0;

      el.style.transform = axis === 'x'
        ? `translate3d(${rendered.toFixed(1)}px, 0, 0)`
        : `translate3d(0, ${rendered.toFixed(1)}px, 0)`;
      el.style.opacity = String((1 - progress * 0.85).toFixed(3));
    }

    function finishDrag(e, cancelled) {
      if (e.pointerId !== activePointerId) return;
      if (typeof el.releasePointerCapture === 'function') {
        try {
          el.releasePointerCapture(e.pointerId);
        } catch (_err) {}
      }
      const wasDragging = isDragging;
      const d = delta;
      const elapsed = Math.max(1, performance.now() - startTime);
      const vel = Math.abs(instantVelocity) > Math.abs(d / elapsed) ? instantVelocity : d / elapsed;

      activePointerId = null;
      isDragging = false;
      delta = 0;
      resetStyles();

      if (!wasDragging || cancelled) return;
      const signedDist = d * direction;
      const signedVel = vel * direction;
      if (signedDist > 10 && shouldCommitByMomentum(signedDist, 42, Math.max(0, signedVel))) {
        if (typeof onDismiss === 'function') onDismiss();
      }
    }

    const onPointerUp = (e) => finishDrag(e, false);
    const onPointerCancel = (e) => finishDrag(e, true);

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerCancel);

    return () => {
      resetStyles();
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerCancel);
    };
  }

  global.TingeGestures = {
    VELOCITY_DISMISS_THRESHOLD,
    clamp,
    lerp,
    rubberBand,
    shouldCommitByMomentum,
    attachCardStackGestures,
    attachBottomSheetGestures,
    attachSwipeToDismiss
  };
})(window);
