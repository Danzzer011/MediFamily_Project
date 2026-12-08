import { useEffect, useRef, useState } from 'react';

import { toAppError } from '../../models/errors';
import { stockOf, type Medication, type MedicationStock } from '../../models/Medication';
import { formatAmount, parseStockAmount, stepQuantity, validateStockForm } from '../../models/stock';
import { medicationRepository } from '../../repositories/medicationRepository';

/** What the page should do after Save. */
export type StockSaveOutcome = 'saved' | 'nothing_to_save' | 'confirm_stop_tracking' | 'not_saved';

// ViewModel for updating one medication's stock by hand (FR06): remaining quantity, unit and
// refill threshold, or stop tracking it. Stock never changes because a reminder fired.
export function useStockFormViewModel(profileId: string, medicationId: string) {
  const [medication, setMedication] = useState<Medication | null>(null);
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('tablets');
  const [threshold, setThreshold] = useState('');

  const [quantityError, setQuantityError] = useState('');
  const [unitError, setUnitError] = useState('');
  const [thresholdError, setThresholdError] = useState('');
  const [formError, setFormError] = useState('');
  const [staleRecord, setStaleRecord] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const busy = useRef(false); // blocks a second tap before React has re-rendered

  // fill the form with the saved stock; blank fields mean "not recorded", never zero
  useEffect(() => {
    let active = true;
    medicationRepository
      .getMedication(medicationId)
      .then((loaded) => {
        if (!active) return;
        if (loaded.profileId !== profileId) {
          setLoadError('This medication is not part of this profile.');
          return;
        }
        const stock = stockOf(loaded);
        setLoadError('');
        setMedication(loaded);
        setQuantity(stock ? formatAmount(stock.remainingQuantity) : '');
        setUnit(stock ? stock.stockUnit : 'tablets');
        setThreshold(stock ? formatAmount(stock.refillThreshold) : '');
        setStaleRecord(false);
        setFormError('');
        setQuantityError('');
        setUnitError('');
        setThresholdError('');
      })
      .catch((error) => active && setLoadError(toAppError(error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, medicationId, reloadCount]);

  function changeQuantity(text: string) {
    setQuantity(text);
    setQuantityError('');
    setFormError('');
  }

  function changeUnit(text: string) {
    setUnit(text);
    setUnitError('');
    setQuantityError('');
    setThresholdError('');
    setFormError('');
  }

  function changeThreshold(text: string) {
    setThreshold(text);
    setThresholdError('');
    setFormError('');
  }

  // the −1 / +1 buttons: quick manual corrections that never go below zero
  function adjustQuantity(change: number) {
    changeQuantity(stepQuantity(quantity, change, unit));
  }

  // throws away unsaved changes and loads the latest saved version
  function reloadLatest() {
    setLoading(true);
    setReloadCount((count) => count + 1);
  }

  async function saveStock(stock: MedicationStock | null): Promise<boolean> {
    if (!medication || busy.current) return false;
    busy.current = true;
    setSaving(true);
    try {
      const saved = await medicationRepository.updateStock(medication.profileId, medication.id, medication.version, stock);
      setMedication(saved);
      return true;
    } catch (error) {
      const appError = toAppError(error);
      setFormError(
        appError.code === 'stale_record'
          ? 'This medication was changed after you opened it (on another screen or by someone sharing this profile), so the stock was not saved. ' +
              'Your numbers are still in the form. Load the latest version to continue.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record');
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function save(): Promise<StockSaveOutcome> {
    if (busy.current || !medication) return 'not_saved';
    const result = validateStockForm({ quantity, unit, threshold });
    setFormError('');
    if (!result.ok) {
      setQuantityError(result.errors.quantity);
      setUnitError(result.errors.unit);
      setThresholdError(result.errors.threshold);
      return 'not_saved';
    }
    setQuantityError('');
    setUnitError('');
    setThresholdError('');
    if (result.stock === null) {
      // every field is blank: that is "not recorded", which is only a change if stock was recorded before
      if (stockOf(medication) === null) return 'nothing_to_save';
      setConfirmingStop(true);
      return 'confirm_stop_tracking';
    }
    return (await saveStock(result.stock)) ? 'saved' : 'not_saved';
  }

  function askToStopTracking() {
    setFormError('');
    setConfirmingStop(true);
  }

  function cancelStopTracking() {
    setConfirmingStop(false);
  }

  // clears all three stock fields: "not recorded", which is not the same as zero stock
  async function confirmStopTracking(): Promise<boolean> {
    const stopped = await saveStock(null);
    if (stopped) setConfirmingStop(false);
    return stopped;
  }

  // live preview of the alert while typing; the lists always use the saved values
  const quantityNumber = parseStockAmount(quantity, 'quantity', unit).value;
  const thresholdNumber = parseStockAmount(threshold, 'threshold', unit).value;
  const wouldNeedRefill = quantityNumber !== null && thresholdNumber !== null && quantityNumber <= thresholdNumber;

  return {
    medication,
    isTracked: medication !== null && stockOf(medication) !== null,
    quantity,
    unit,
    threshold,
    quantityError,
    unitError,
    thresholdError,
    formError,
    staleRecord,
    loading,
    loadError,
    saving,
    confirmingStop,
    wouldNeedRefill,
    /** The − button does nothing on a blank quantity or at 0, so it is shown disabled. */
    canDecrease: quantityNumber !== null && quantityNumber > 0,
    changeQuantity,
    changeUnit,
    changeThreshold,
    adjustQuantity,
    reloadLatest,
    save,
    askToStopTracking,
    cancelStopTracking,
    confirmStopTracking,
  };
}
