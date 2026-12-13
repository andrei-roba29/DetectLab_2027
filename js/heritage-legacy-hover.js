/* Hover previews for the existing Leaflet Heritage point layers. Keep their
 * click popups, links and templates; a click pins the same popup. */
(function (root) {
    'use strict';
    var maps = new WeakMap();
    function wire(layer, map) {
        if (!layer || !map || !layer.on || !layer.getPopup || layer._dlHeritageHoverWired) return;
        layer._dlHeritageHoverWired = true;
        var state = maps.get(map);
        if (!state) {
            state = {layer:null, pinned:false, timer:null};
            maps.set(map,state);
            // Leaflet closes popups on a blank map click; clear our pin too.
            map.on('popupclose', function (event) {
                if (state.layer && state.layer.getPopup() === event.popup) {
                    state.layer = null; state.pinned = false;
                }
            });
            map.on('moveend', function () {
                if (state.layer && !state.pinned) { state.layer.closePopup(); state.layer = null; }
            });
        }
        function cancel() { if (state.timer) { clearTimeout(state.timer); state.timer = null; } }
        layer.on('mouseover', function () {
            cancel();
            if (state.pinned && state.layer && state.layer !== layer) return;
            if (state.layer !== layer) {
                if (state.layer && !state.pinned) state.layer.closePopup();
                state.layer = layer;
                state.pinned = false;
                layer.openPopup();
            }
            var popup = layer.getPopup(), element = popup && popup.getElement && popup.getElement();
            if (element && !element._dlHeritageHoverWired) {
                element._dlHeritageHoverWired = true;
                element.addEventListener('mouseenter',cancel);
                element.addEventListener('mouseleave',function () {
                    if (state.layer === layer && !state.pinned) {
                        cancel(); state.timer = setTimeout(function () {
                            state.timer = null;
                            if (state.layer === layer && !state.pinned) { layer.closePopup(); state.layer = null; }
                        },180);
                    }
                });
            }
        });
        layer.on('mouseout', function () {
            if (state.layer !== layer || state.pinned) return;
            cancel();
            state.timer = setTimeout(function () {
                state.timer = null;
                if (state.layer === layer && !state.pinned) { layer.closePopup(); state.layer = null; }
            },180);
        });
        layer.on('click', function () { cancel(); state.layer = layer; state.pinned = true; });
        layer.on('remove', function () {
            if (state.layer === layer) { cancel(); layer.closePopup(); state.layer = null; state.pinned = false; }
        });
    }
    root.DetectLabLegacyHeritageHover = {wire:wire};
})(window);
