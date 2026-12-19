"use client";

import { Plus, CreditCard, Merge, X } from "lucide-react";
import { useState, useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { toast } from "react-hot-toast";
import PageHeader from "@/components/PageHeader";
import ScheduledToggle from "@/components/ScheduledToggle";
import FeatureDisabledState from "@/components/FeatureDisabledState";
import { useIsFeatureEnabled } from "@/lib/data-hooks/accounts/useFeatureSettings";
import { default as CardComponent } from "@/components/cards/Card";
import DeleteConfirmationModal from "@/components/DeleteConfirmationModal";
import Modal from "@/components/Modal";
import AddCardForm from "@/components/cards/AddCardForm";
import MergeCardsModal from "@/components/cards/MergeCardsModal";
import MergeSelectionBar from "@/components/MergeSelectionBar";
import { CardPaymentModal } from "@/components/transactions/CardPaymentModal";
import {
  useGeneralCards,
  useDeleteCard,
  useCreateCard,
  useUpdateCard,
  useMergeCards,
} from "@/lib/data-hooks/cards/useCards";
import { CardApiError } from "@/lib/data-hooks/services/cards";
import type {
  Card as ApiCard,
  CollapsedTransfersDetails,
} from "@/lib/types/card";
import { usePageLoading } from "@/components/ConditionalLayout";
import type { CardType } from "@prisma/client";
import Button from "@/components/Button";
import Tabs from "@/components/Tabs";
import { isCardInUse, mapApiCardToCard, type Card } from "@/lib/utils/cards";
import { roundToCents, formatMetricCurrency } from "@/lib/utils";
import { Metric, MetricStrip } from "@/components/MetricStrip";

interface User {
  id: string;
  name: string;
  firstName: string;
  lastName: string;
  email: string | null;
  role: string;
}

// A 409 from the create endpoint means the user already has a general card
// with this name or last-four digits.
const isDuplicateCardError = (err: unknown): boolean =>
  err instanceof CardApiError && err.status === 409;

type CardUsage = "in-use" | "all";

const CardsPage = () => {
  const router = useRouter();
  const { data: session } = useSession();
  const cardsEnabled = useIsFeatureEnabled("cards");
  const { data: apiCards, isLoading, error } = useGeneralCards();
  const deleteCardMutation = useDeleteCard();
  const createCardMutation = useCreateCard();
  const updateCardMutation = useUpdateCard();
  const mergeCardsMutation = useMergeCards();
  const [cardToDelete, setCardToDelete] = useState<Card | null>(null);
  const [showAddCardModal, setShowAddCardModal] = useState(false);
  const [cardToEdit, setCardToEdit] = useState<ApiCard | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [showCardPaymentModal, setShowCardPaymentModal] = useState(false);
  const [activeOwner, setActiveOwner] = useState<string>("all");
  const [usage, setUsage] = useState<CardUsage>("in-use");

  // Merge cards: selecting 2+ of the user's own general cards to combine
  // into one they explicitly choose as the survivor.
  const [isSelectingForMerge, setIsSelectingForMerge] = useState(false);
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);
  // Set when the merge would put both legs of card payments on one card.
  const [collapsedMerge, setCollapsedMerge] = useState<{
    targetId: string;
    collapsedTransfers: number;
  } | null>(null);

  // Map API cards to component cards
  const cards: Card[] = useMemo(() => {
    const ownerIds = users.map((u) => u.id);
    return apiCards
      ? apiCards.map((apiCard) => mapApiCardToCard(apiCard, ownerIds))
      : [];
  }, [apiCards, users]);

  // Fetch users for the account
  const fetchUsers = async () => {
    setLoadingUsers(true);
    try {
      const response = await fetch("/api/users");
      if (!response.ok) {
        throw new Error("Failed to fetch users");
      }
      const usersData = (await response.json()) as User[];
      setUsers(usersData);
    } catch (err) {
      console.error("Error fetching users:", err);
      toast.error("Failed to load users. Please refresh the page.");
    } finally {
      setLoadingUsers(false);
    }
  };

  // Fetch users when component mounts
  useEffect(() => {
    if (session) {
      void fetchUsers();
    }
  }, [session]);

  const handleAddCard = () => {
    setShowAddCardModal(true);
    setCardToEdit(null);
  };

  const handleCancelAdd = () => {
    setShowAddCardModal(false);
  };

  const handleCancelEdit = () => {
    setCardToEdit(null);
  };

  const handleSubmitCard = async (data: {
    name: string;
    lastFourDigits?: string;
    cardType: CardType;
    spendingLimit?: string;
    userId: string;
  }) => {
    try {
      const cardData = {
        ...data,
        spendingLimit:
          data.spendingLimit === "" || data.spendingLimit === undefined
            ? undefined
            : Number(data.spendingLimit),
        cardType: data.cardType,
      };

      if (cardToEdit) {
        await updateCardMutation.mutateAsync({
          id: cardToEdit.id,
          data: cardData,
        });
        setCardToEdit(null);
        toast.success("Card updated successfully!");
      } else {
        await createCardMutation.mutateAsync(cardData);
        setShowAddCardModal(false);
        // A new credit card owes nothing yet, so "In use" would hide it.
        setUsage("all");
        toast.success("Card created successfully!");
      }
    } catch (err) {
      console.error("Failed to save card:", err);
      if (isDuplicateCardError(err)) {
        toast.error(
          "You already have a card with this name or last four digits",
        );
      } else {
        toast.error("Failed to save card. Please try again.");
      }
    }
  };

  const handleEditCard = (card: Card) => {
    const originalApiCard = apiCards?.find((c) => c.id === card.id);
    if (!originalApiCard) {
      console.error("Failed to load card data for editing");
      return;
    }

    setCardToEdit(originalApiCard);
  };

  const handleCopyCard = async (card: Card) => {
    try {
      const originalApiCard = apiCards?.find((c) => c.id === card.id);
      if (!originalApiCard) {
        console.error("Failed to load card data for copying");
        toast.error("Failed to load card data for copying");
        return;
      }

      // Create a copy with "Copy" appended to the name. The copy is a
      // different physical card, so don't carry over the last-four digits —
      // they must stay unique per owner (the server 409s on a match).
      const copyData = {
        name: `${originalApiCard.name} Copy`,
        cardType: originalApiCard.cardType,
        spendingLimit: originalApiCard.spendingLimit,
        userId: originalApiCard.userId,
      };

      await createCardMutation.mutateAsync(copyData);
      setUsage("all");
      toast.success("Card copied successfully!");
    } catch (err) {
      console.error("Failed to copy card:", err);
      if (isDuplicateCardError(err)) {
        toast.error("You already have a card with this name");
      } else {
        toast.error("Failed to copy card. Please try again.");
      }
    }
  };

  const handleDeleteCard = (card: Card) => {
    setCardToDelete(card);
  };

  const handleConfirmDelete = async () => {
    if (!cardToDelete) return;

    try {
      await deleteCardMutation.mutateAsync(cardToDelete.id);
      setCardToDelete(null);
      toast.success("Card deleted successfully!");
    } catch (err) {
      // Error is handled by the mutation
      console.error("Failed to delete card:", err);
      toast.error("Failed to delete card. Please try again.");
    }
  };

  const handleCancelDelete = () => {
    setCardToDelete(null);
  };

  const handleCardClick = (card: Card) => {
    router.push(`/cards/${card.id}`);
  };

  // Toggles merge-selection mode on/off, clearing any selection and closing
  // other in-flight card actions so they don't overlap with it.
  const handleToggleMergeMode = () => {
    // Duplicates to merge are often paid-off cards that "In use" hides.
    if (!isSelectingForMerge) setUsage("all");
    setIsSelectingForMerge((prev) => !prev);
    setSelectedCardIds([]);
    setCardToEdit(null);
    setShowAddCardModal(false);
  };

  const handleToggleCardSelection = (card: Card) => {
    setSelectedCardIds((prev) =>
      prev.includes(card.id)
        ? prev.filter((id) => id !== card.id)
        : [...prev, card.id],
    );
  };

  const handleOpenMergeModal = () => {
    setMergeTargetId(null);
    setShowMergeModal(true);
  };

  const handleCloseMergeModal = () => {
    setShowMergeModal(false);
    setMergeTargetId(null);
  };

  const handleConfirmMerge = async (
    targetId: string,
    deleteCollapsedTransfers = false,
  ) => {
    try {
      await mergeCardsMutation.mutateAsync({
        sourceIds: selectedCardIds.filter((id) => id !== targetId),
        targetId,
        deleteCollapsedTransfers,
      });
      toast.success(`Merged ${selectedCardIds.length} cards successfully!`);
      setShowMergeModal(false);
      setMergeTargetId(null);
      setCollapsedMerge(null);
      setIsSelectingForMerge(false);
      setSelectedCardIds([]);
    } catch (err) {
      if (
        err instanceof CardApiError &&
        err.status === 409 &&
        !deleteCollapsedTransfers
      ) {
        const details = err.details as CollapsedTransfersDetails | undefined;
        if (details?.collapsedTransfers) {
          setShowMergeModal(false);
          setCollapsedMerge({
            targetId,
            collapsedTransfers: details.collapsedTransfers,
          });
          return;
        }
      }
      console.error("Failed to merge cards:", err);
      toast.error("Failed to merge cards. Please try again.");
    }
  };

  const selectedCardsForMerge = useMemo(
    () => cards.filter((card) => selectedCardIds.includes(card.id)),
    [cards, selectedCardIds],
  );

  const { totalSpent, totalLimit, available, creditCards } = useMemo(() => {
    const totalSpent = cards.reduce((sum, card) => sum + card.amountSpent, 0);
    const totalLimit = cards
      .filter(
        (card) => card.type === "credit" || card.type === "business_credit",
      )
      .reduce((sum, card) => sum + (card.spendingLimit ?? 0), 0);
    const available = roundToCents(
      cards
        .filter((card) => card.spendingLimit)
        .reduce(
          (sum, card) => sum + (card.spendingLimit ?? 0) - card.amountSpent,
          0,
        ),
    );
    const creditCards = cards.filter(
      (card) => card.type === "credit" || card.type === "business_credit",
    ).length;

    return { totalSpent, totalLimit, available, creditCards };
  }, [cards]);
  const metricStrip = [totalSpent, totalLimit, available];

  const usageCards = useMemo(
    () => (usage === "all" ? cards : cards.filter(isCardInUse)),
    [cards, usage],
  );

  // Build a tab per card owner. Only surface tabs when more than one person
  // owns cards; a single owner just shows everything (no tabs needed). Owners
  // come from every card so a tab doesn't vanish under "In use"; counts follow
  // the usage filter.
  const ownerTabs = useMemo(() => {
    const byOwner = new Map<
      string,
      { id: string; label: string; count: number }
    >();
    for (const card of cards) {
      if (!byOwner.has(card.userId)) {
        byOwner.set(card.userId, {
          id: card.userId,
          label: card.user,
          count: 0,
        });
      }
    }
    for (const card of usageCards) {
      const owner = byOwner.get(card.userId);
      if (owner) owner.count += 1;
    }
    const owners = Array.from(byOwner.values());
    if (owners.length <= 1) return [];
    return [
      { id: "all", label: "Everyone", count: usageCards.length },
      ...owners,
    ];
  }, [cards, usageCards]);

  // Guard against a stale selection (e.g. the selected owner's last card was
  // deleted) by falling back to "all" when the active owner has no tab.
  const effectiveOwner = useMemo(() => {
    if (activeOwner === "all") return "all";
    return ownerTabs.some((tab) => tab.id === activeOwner)
      ? activeOwner
      : "all";
  }, [activeOwner, ownerTabs]);

  const ownerCards = useMemo(
    () =>
      effectiveOwner === "all"
        ? cards
        : cards.filter((card) => card.userId === effectiveOwner),
    [cards, effectiveOwner],
  );

  const ownerInUseCards = useMemo(
    () => ownerCards.filter(isCardInUse),
    [ownerCards],
  );

  const usageTabs = [
    { id: "in-use" as const, label: "In use", count: ownerInUseCards.length },
    { id: "all" as const, label: "All", count: ownerCards.length },
  ];

  const visibleCards = usage === "all" ? ownerCards : ownerInUseCards;

  // Prune selections that fall out of the owner or usage filter (e.g. the
  // user switches tabs mid-selection) so the merge count never includes
  // hidden cards.
  useEffect(() => {
    setSelectedCardIds((prev) => {
      const next = prev.filter((id) =>
        visibleCards.some((card) => card.id === id),
      );
      return next.length === prev.length ? prev : next;
    });
  }, [visibleCards]);

  // Keep the chosen survivor in sync with the selection: if the selected
  // cards change while the merge modal is open (e.g. the pruning above
  // removed one), a survivor that's no longer selected must be re-chosen
  // rather than silently merged into.
  useEffect(() => {
    setMergeTargetId((prev) =>
      prev && !selectedCardIds.includes(prev) ? null : prev,
    );
  }, [selectedCardIds]);

  // One rail per owner, credit then debit then cash within each.
  const ownerGroups = useMemo(() => {
    const typeOrder = (card: Card) =>
      card.type === "credit" || card.type === "business_credit"
        ? 0
        : card.type === "cash"
          ? 2
          : 1;
    const groups = new Map<
      string,
      { id: string; label: string; cards: Card[] }
    >();
    for (const card of visibleCards) {
      const group = groups.get(card.userId);
      if (group) {
        group.cards.push(card);
      } else {
        groups.set(card.userId, {
          id: card.userId,
          label: card.user,
          cards: [card],
        });
      }
    }
    const result = Array.from(groups.values());
    for (const group of result) {
      group.cards.sort((a, b) => typeOrder(a) - typeOrder(b));
    }
    return result;
  }, [visibleCards]);

  // Renders either the inline edit form (when this card is the one being
  // edited) or the card tile itself, for every owner rail below.
  const renderCardTile = (card: Card) => {
    const isEditing = cardToEdit?.id === card.id;

    if (isEditing) {
      return (
        <AddCardForm
          key={`edit-${card.id}`}
          onSubmit={handleSubmitCard}
          onCancel={handleCancelEdit}
          isLoading={updateCardMutation.isPending}
          cardToEdit={{
            id: cardToEdit.id,
            name: cardToEdit.name,
            lastFourDigits: cardToEdit.lastFourDigits,
            cardType: cardToEdit.cardType,
            spendingLimit: cardToEdit.spendingLimit,
            userId: cardToEdit.userId,
          }}
          users={users}
          loadingUsers={loadingUsers}
          defaultValues={{
            name: cardToEdit.name,
            lastFourDigits: cardToEdit.lastFourDigits ?? "",
            cardType: cardToEdit.cardType,
            spendingLimit: cardToEdit.spendingLimit?.toString() ?? "",
            userId: cardToEdit.userId,
          }}
        />
      );
    }

    return (
      <CardComponent
        key={card.id}
        card={card}
        onEdit={handleEditCard}
        onCopy={handleCopyCard}
        onDelete={handleDeleteCard}
        onClick={handleCardClick}
        canEdit={card.userId === session?.user?.id}
        general={true}
        selectable={isSelectingForMerge}
        selected={selectedCardIds.includes(card.id)}
        onToggleSelect={handleToggleCardSelection}
      />
    );
  };

  usePageLoading(isLoading, "Loading cards...");
  if (isLoading) {
    return null;
  }

  if (!cardsEnabled) {
    return <FeatureDisabledState moduleLabel="Cards" />;
  }

  if (error) {
    return (
      <div className="flex h-screen items-center justify-center">
        <span className="text-lg text-red-500">
          {error instanceof Error ? error.message : "Failed to load cards"}
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col bg-surface lg:h-screen">
      <PageHeader
        title={isSelectingForMerge ? "Select cards to merge" : "Cards"}
        description={
          isSelectingForMerge
            ? selectedCardIds.length > 0
              ? `${selectedCardIds.length} selected — tap your own cards to choose which to merge`
              : "Tap your own cards to choose which to merge"
            : "The cards on your account, tracked across every budget"
        }
        actions={
          isSelectingForMerge
            ? [
                {
                  label: "Cancel",
                  onClick: handleToggleMergeMode,
                  icon: <X className="h-4 w-4" />,
                  variant: "outline" as const,
                },
              ]
            : [
                {
                  label: "Add card",
                  onClick: handleAddCard,
                  icon: <Plus className="h-4 w-4" />,
                  variant: "primary" as const,
                },
                {
                  label: "Merge cards",
                  onClick: handleToggleMergeMode,
                  icon: <Merge className="h-4 w-4" />,
                },
                {
                  label: "Pay card or transfer",
                  onClick: () => setShowCardPaymentModal(true),
                  icon: <CreditCard className="h-4 w-4" />,
                },
              ]
        }
      />

      <div className="pt-4 lg:flex-1 lg:overflow-hidden lg:pt-0">
        <div className="lg:h-full lg:overflow-y-auto">
          <div
            className={`mx-auto w-full px-4 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8 ${
              isSelectingForMerge
                ? "pb-40 sm:pb-40 lg:pb-24"
                : "pb-28 sm:pb-28 lg:pb-8"
            }`}
          >
            <div className="mb-2 flex justify-end">
              <ScheduledToggle />
            </div>
            {/* Overview Stats */}
            <MetricStrip className="mb-4 sm:mb-6">
              <Metric
                label="Total spent"
                value={formatMetricCurrency(totalSpent, metricStrip)}
                hint="Across all cards"
              />

              <Metric
                label="Credit limit"
                value={formatMetricCurrency(totalLimit, metricStrip)}
                hint="Across credit cards"
              />

              <Metric
                label="Available"
                value={formatMetricCurrency(available, metricStrip)}
                hint="Left on cards with a limit"
                valueClassName={available < 0 ? "text-red-600" : undefined}
              />

              <Metric
                label="Credit cards"
                value={creditCards}
                hint={`${cards.length - creditCards} debit & cash cards`}
              />
            </MetricStrip>

            <div className="mb-6 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-xl font-semibold tracking-tight text-gray-900">
                  Account cards
                </h2>
                {cards.length > 0 && (
                  <Tabs
                    ariaLabel="Filter cards by use"
                    items={usageTabs}
                    value={usage}
                    onChange={setUsage}
                  />
                )}
              </div>

              {/* Owner tabs, only when more than one person owns cards */}
              {ownerTabs.length > 1 && (
                <Tabs
                  ariaLabel="Filter cards by owner"
                  items={ownerTabs}
                  value={effectiveOwner}
                  onChange={setActiveOwner}
                  scroll
                />
              )}
            </div>

            <div className="flex flex-col gap-6 sm:gap-8">
              {ownerGroups.map((group) => (
                <section key={group.id} aria-label={`${group.label}'s cards`}>
                  {ownerGroups.length > 1 && (
                    <h3 className="mb-3 flex items-baseline gap-2 text-sm font-semibold text-gray-900">
                      {group.label}
                      <span className="font-normal tabular-nums text-gray-500">
                        {group.cards.length}
                      </span>
                    </h3>
                  )}
                  {/* Swipeable rail bleeding into the gutter below lg; py-1
                      keeps the merge selection ring from being clipped. */}
                  <div className="scrollbar-hide -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 py-1 sm:-mx-6 sm:scroll-px-6 sm:gap-4 sm:px-6 lg:mx-0 lg:grid lg:grid-cols-3 lg:gap-6 lg:overflow-visible lg:px-0 lg:py-0">
                    {group.cards.map((card) => (
                      <div
                        key={card.id}
                        className={`shrink-0 snap-start lg:w-auto lg:max-w-none ${
                          cardToEdit?.id === card.id
                            ? "w-full sm:w-96"
                            : "w-[85%] max-w-sm sm:w-80"
                        }`}
                      >
                        {renderCardTile(card)}
                      </div>
                    ))}
                  </div>
                </section>
              ))}

              {cards.length > 0 && visibleCards.length === 0 && (
                <p className="card-surface p-6 text-center text-sm text-gray-500">
                  No cards in use. Paid-off credit cards are under All.
                </p>
              )}

              {/* Empty State - only show if no cards */}
              {cards.length === 0 && (
                <div className="text-center">
                  <div className="card-surface flex flex-col items-center justify-center gap-3 p-10">
                    <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-muted text-gray-400">
                      <CreditCard className="h-7 w-7" strokeWidth={1.5} />
                    </div>
                    <h3 className="text-lg font-semibold tracking-tight text-gray-900">
                      No cards yet
                    </h3>
                    <p className="text-sm text-gray-500">
                      Add a card once and use it across all your budgets
                    </p>
                    <Button onClick={handleAddCard} variant="primary">
                      <Plus className="h-4 w-4" />
                      Add card
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Merge selection action bar — sticks to the bottom of the
              scrollable content, offset above the mobile bottom tab bar
              (~56px + safe area) so it never sits underneath it. */}
          {isSelectingForMerge && (
            <MergeSelectionBar
              selectedCount={selectedCardIds.length}
              itemNoun="cards"
              onMerge={handleOpenMergeModal}
            />
          )}
        </div>
      </div>

      {/* Add Card Modal */}
      <Modal
        isOpen={showAddCardModal}
        onClose={handleCancelAdd}
        title="Add card"
      >
        <AddCardForm
          inModal
          onSubmit={handleSubmitCard}
          onCancel={handleCancelAdd}
          isLoading={createCardMutation.isPending}
          users={users}
          loadingUsers={loadingUsers}
          defaultValues={{
            userId:
              users.length === 1
                ? (users[0]?.id ?? "")
                : (session?.user?.id ?? ""),
          }}
        />
      </Modal>

      {/* Delete Confirmation Modal */}
      {cardToDelete && (
        <DeleteConfirmationModal
          isOpen={!!cardToDelete}
          onClose={handleCancelDelete}
          onConfirm={handleConfirmDelete}
          title="Delete card"
          message={`Are you sure you want to delete "${cardToDelete?.name ?? ""}"? This action cannot be undone.`}
          itemName={cardToDelete?.name ?? ""}
          isLoading={deleteCardMutation.isPending}
          confirmText="Delete card"
        />
      )}

      {collapsedMerge && (
        <DeleteConfirmationModal
          isOpen
          onClose={() => {
            setCollapsedMerge(null);
            setMergeTargetId(null);
            setIsSelectingForMerge(false);
            setSelectedCardIds([]);
          }}
          onConfirm={() =>
            void handleConfirmMerge(collapsedMerge.targetId, true)
          }
          title="Delete transfers to merge?"
          message={
            collapsedMerge.collapsedTransfers === 1
              ? "1 card payment or transfer between these cards will be deleted, because after the merge both sides would be on the same card."
              : `${collapsedMerge.collapsedTransfers} card payments or transfers between these cards will be deleted, because after the merge both sides would be on the same card.`
          }
          itemName=""
          isLoading={mergeCardsMutation.isPending}
          loadingText="Merging..."
          confirmText="Delete and merge"
          cancelText="Cancel"
        />
      )}

      {/* Card Payment Modal */}
      {showCardPaymentModal && (
        <CardPaymentModal
          isOpen={showCardPaymentModal}
          onClose={() => setShowCardPaymentModal(false)}
        />
      )}

      {/* Merge Cards Modal */}
      {showMergeModal && (
        <MergeCardsModal
          isOpen={showMergeModal}
          onClose={handleCloseMergeModal}
          onConfirm={handleConfirmMerge}
          cards={selectedCardsForMerge}
          targetId={mergeTargetId}
          onSelectTarget={setMergeTargetId}
          isLoading={mergeCardsMutation.isPending}
        />
      )}
    </div>
  );
};

export default CardsPage;
