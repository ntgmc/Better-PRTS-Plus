    // =========================================================================
    //                         MODULE 3: 筛选更新调度
    // =========================================================================

    function createFilterUpdateCoordinator({ requestFrame, cancelFrame, setDelay, clearDelay, run }) {
        let frameId = null;
        let delayId = null;
        let pendingCards = null;
        let scope = 'full';

        function collect(options = {}) {
            // 同一帧合并请求时，完整刷新优先于重新匹配，重新匹配优先于仅切换显示。
            if (options.forceFull !== false && scope !== 'full') {
                if (!scope || options.scope !== 'display') scope = options.scope || 'full';
            }
            if (!options.dirtyCards) return;
            if (!pendingCards) pendingCards = new Set();
            options.dirtyCards.forEach(card => {
                if (card) pendingCards.add(card);
            });
        }

        function request(options = {}) {
            collect(options);
            if (delayId !== null) clearDelay(delayId);
            delayId = null;
            if (frameId !== null) return;
            frameId = requestFrame(() => {
                frameId = null;
                run();
            });
        }

        function schedule(delay = 80, options = {}) {
            collect(options);
            if (frameId !== null) return;
            if (delayId !== null) clearDelay(delayId);
            delayId = setDelay(() => {
                delayId = null;
                request({ forceFull: false });
            }, delay);
        }

        function takeWork(allCards) {
            const dirtyCards = pendingCards
                ? Array.from(pendingCards).filter(card => card.isConnected !== false)
                : [];
            const processAll = Boolean(scope) || pendingCards === null;
            const work = { cards: processAll ? allCards : dirtyCards, processAll,
                scope: dirtyCards.length ? 'full' : scope || 'full' };
            pendingCards = null;
            scope = null;
            return work;
        }

        function reset() {
            pendingCards = null;
            scope = 'full';
        }

        function dispose() {
            if (frameId !== null) cancelFrame(frameId);
            if (delayId !== null) clearDelay(delayId);
            frameId = null;
            delayId = null;
            reset();
        }

        return { request, schedule, takeWork, reset, dispose };
    }
