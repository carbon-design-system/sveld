<script>
  /**
   * @typedef {object} NotificationData
   * @property {string} [id] - Optional id for deduplication
   * @property {"error" | "info" | "success"} [kind]
   * @property {string} [title]
   */

  /**
   * Add a notification to the queue.
   * If a notification with the same id exists, the call is ignored.
   * @param {NotificationData} notification
   * @returns {string} The notification id
   */
  export function add(notification) {
    const id = notification.id ?? "id";
    return id;
  }

  /**
   * Show a notification built from its parts.
   * @param {object} options
   * @param {string} options.title - Heading text
   * @param {"error" | "info"} [options.kind]
   * @returns {string} The notification id
   */
  export function show(options) {
    return add(options);
  }

  /**
   * Remove a notification by id.
   * @param {string} id
   * @returns {boolean} True if the notification was found and removed
   */
  export function remove(id) {
    return true;
  }

  /**
   * Clear all notifications.
   * @returns {void}
   */
  export function clear() {}

  /**
   * Get notification count.
   * @returns {number} The number of notifications
   */
  export function getCount() {
    return 0;
  }

  /**
   * Update a notification.
   * @param {string} id - The notification id
   * @param {NotificationData} data - The updated notification data
   * @returns {boolean} True if the notification was updated
   */
  export function update(id, data) {
    return true;
  }

  /**
   * `@return` is an alias for `@returns`.
   * @param {string} id
   * @return {object} The user object
   */
  export function getUser(id) {
    return {};
  }

  /**
   * Function with only @param, no @returns (typed from what the body returns)
   * @param {string} message
   */
  export function log(message) {
    console.log(message);
  }

  /**
   * Computes the depth of a tree leaf node relative to <ul role="tree" />
   * @param {HTMLLIElement} node - The list item element representing the tree node
   * @returns {number} The depth of the node (0-based, where 0 is the root level)
   * @example
   * ```js
   * let nodeElement;
   * $: depth = computeTreeLeafDepth(nodeElement);
   * ```
   */
  export function computeTreeLeafDepth(node) {
    let depth = 0;
    if (node == null) return depth;
    let parentNode = node.parentNode;
    while (parentNode != null && parentNode.getAttribute("role") !== "tree") {
      parentNode = parentNode.parentNode;
      if (parentNode.tagName === "LI") depth++;
    }
    return depth;
  }
</script>
