
(function (root, factory) {
    const api = factory();

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        root.JCNVariantAllocation = api;
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {

    function array(value) {
        if (typeof value === "string") {
            try {
                value = JSON.parse(value);
            } catch {
                throw new Error("Invalid inventory data.");
            }
        }

        if (!Array.isArray(value)) {
            throw new Error("Invalid inventory configuration.");
        }

        return value;
    }

    function quantity(value) {
        if (value === null || value === undefined ||
            String(value).trim() === "") {
            throw new Error("Every stock quantity must be entered.");
        }

        const number = Number(value);

        if (!Number.isSafeInteger(number) ||
            number < 0 ||
            number > 2147483647) {
            throw new Error(
                "Quantities must be non-negative whole numbers."
            );
        }

        return number;
    }

    function prepare(product) {
        const sizes = array(product.sizes).map(item => ({
            size: String(item?.size || "").trim().toUpperCase(),
            quantity: quantity(item?.qty)
        }));

        const colors = array(product.colors).map(color => {
            if (typeof color !== "string") {
                throw new Error("Invalid product color.");
            }

            return color.trim();
        });

        if (!sizes.length || !colors.length ||
            sizes.some(item => !item.size || item.size.length > 16) ||
            colors.some(color => !color || color.length > 100)) {
            throw new Error("Product sizes or colors are invalid.");
        }

        if (new Set(sizes.map(item => item.size)).size !== sizes.length) {
            throw new Error("Duplicate sizes detected.");
        }

        if (new Set(colors.map(color =>
            color.toLowerCase()
        )).size !== colors.length) {
            throw new Error("Duplicate colors detected.");
        }

        if (sizes.length * colors.length > 500) {
            throw new Error("Variant matrix exceeds the supported limit.");
        }

        const total = sizes.reduce(
            (sum, item) => sum + item.quantity, 0
        );

        if (quantity(product.quantity) !== total) {
            throw new Error(
                "Existing product total and size quantities do not match."
            );
        }

        return {
            productId: String(product.id || ""),
            sizes,
            colors,
            total
        };
    }

    function validate(model, values) {
        if (!Array.isArray(values) ||
            values.length !== model.sizes.length) {
            throw new Error("Incomplete variant matrix.");
        }

        const rows = [];

        model.sizes.forEach((size, rowIndex) => {

            const valuesRow = values[rowIndex];

            if (!Array.isArray(valuesRow) ||
                valuesRow.length !== model.colors.length) {
                throw new Error("Incomplete color allocation.");
            }

            const quantities = valuesRow.map(quantity);

            const total = quantities.reduce(
                (sum, value) => sum + value, 0
            );

            if (total !== size.quantity) {
                throw new Error(
                    size.size + ": allocated " + total +
                    " but existing stock is " + size.quantity + "."
                );
            }

            model.colors.forEach((color, columnIndex) => {
                rows.push({
                    size: size.size,
                    color,
                    quantity: quantities[columnIndex]
                });
            });
        });

        return rows;
    }

    return Object.freeze({prepare, validate});
});
