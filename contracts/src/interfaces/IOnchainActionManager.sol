// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

/// @notice The two L1 entry points of Derive's OnchainActionManager that an
/// account-owning contract needs. Signatures are taken from Derive's docs
/// ("Smart contract owners" and "Deposit"); nothing else is assumed.
/// Mainnet proxy: 0xE366CcA474968e33b777E13905829A3b800CFAD3
/// Testnet:       0xd3625eCf97E5554C62A48Ac1c9284C9dCeFceB68
interface IOnchainActionManager {
    /// @param actionType e.g. 51 = SET_SESSION_KEY
    /// @param data for SET_SESSION_KEY:
    ///        abi.encode(address sessionKey, uint256 expirySec, uint256[] scopes, uint256[] subaccountIds)
    ///        expirySec == 0 revokes the key; an empty subaccountIds array means ALL subaccounts.
    function submit(uint256 actionType, bytes calldata data) external payable returns (uint256 actionId);

    /// @notice Pulls `amount` of the asset's underlying L1 ERC-20 (approve first) and
    /// credits a NEW subaccount under `managerId`, owned by `owner`. Crediting is async:
    /// the subaccount id is not known on L1 and is read back from the Derive API.
    /// @param asset the Derive asset address (e.g. USDC 0x57B03E14d409ADC7fAb6CFc44b5886CAD2D5f02b),
    ///        not the L1 token address
    function depositToNewSubaccount(address asset, uint256 amount, uint32 managerId, address owner)
        external
        returns (uint256 actionId);
}
