-- Preserve the usable interior of the standard zone at the new accuracy limit.
UPDATE buildings SET radius_m = 220, max_accuracy_m = 150
WHERE radius_m = 120 AND max_accuracy_m = 50;
