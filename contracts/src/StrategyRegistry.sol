// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title StrategyRegistry
/// @notice Public record of what each vault's keeper is allowed to do. The headline
/// limits are stored as fields so depositors can read them on-chain. The full keeper
/// config (the trend signal, the strategy's sizing, fees) is committed by `paramsHash`
/// = keccak256 of the keeper's canonical JSON, published at `paramsUri`. The keeper
/// refuses to trade when its local hash differs or the vault is halted.
///
/// All vaults follow a daily trend signal on BTC and ETH. The bull vaults are invested
/// while an asset trends up: BULL_PERPS long perps (STRATEGY_PERPS), BULL_OPTIONS long
/// calls (STRATEGY_OPTIONS). The bear vaults are invested while it trends down:
/// BEAR_PERPS short perps (STRATEGY_PERPS_SHORT), BEAR_OPTIONS long puts
/// (STRATEGY_PUTS). The watchdog enforces the limits below off-chain and halts the
/// vault if they are broken.
///
/// Changes go through GOVERNOR_ROLE (the TimelockController), so every change is
/// visible as a scheduled call for the full delay before it lands. The guardian can
/// halt a vault instantly; only the governor can resume it.
contract StrategyRegistry is AccessControl {
    bytes32 public constant GOVERNOR_ROLE = keccak256("GOVERNOR_ROLE");
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");

    /// @notice Strategy codes, as in watchdog/src/chain.ts STRATEGY_CODES.
    uint8 public constant STRATEGY_PERPS = 1; // long perps while trending up
    uint8 public constant STRATEGY_OPTIONS = 2; // long calls while trending up
    uint8 public constant STRATEGY_PERPS_SHORT = 3; // short perps while trending down
    uint8 public constant STRATEGY_PUTS = 4; // long puts while trending down

    uint16 public constant MAX_EXPOSURE_BPS = 20_000; // 2× NAV, perp or call notional
    uint16 public constant MAX_PREMIUM_BPS = 5000; // 50% of NAV of premium per roll
    uint16 public constant BPS = 10_000;

    struct Params {
        uint256 subaccountId; // the Derive vault subaccount
        uint32 managerId; // 5 = BTC/ETH portfolio margin
        address depositAsset; // Derive asset address (USDC 0x57B0...f02b)
        uint8 strategy; // STRATEGY_*
        uint16 maxExposureBps; // most notional held, long or short, of NAV (15000 = 1.5×)
        uint16 maxPremiumBps; // options: most premium paid per roll, of NAV; 0 for perps
        bytes32 paramsHash; // keccak256 of the keeper's canonical config JSON
        string paramsUri; // where that JSON is published
        string[] assets; // underlyings the keeper may trade, e.g. ["BTC", "ETH"]
    }

    struct Vault {
        Params params;
        uint32 version;
        uint64 updatedAt;
        bool halted;
    }

    mapping(bytes32 vaultKey => Vault) internal _vaults;
    bytes32[] public vaultKeys;

    event ParamsSet(bytes32 indexed vaultKey, uint32 version, bytes32 paramsHash, string paramsUri);
    event Halted(bytes32 indexed vaultKey, address indexed by);
    event Resumed(bytes32 indexed vaultKey);

    error UnknownVault(bytes32 vaultKey);
    error InvalidParams(string reason);

    constructor(address governor, address guardian) {
        _grantRole(DEFAULT_ADMIN_ROLE, governor);
        _grantRole(GOVERNOR_ROLE, governor);
        _grantRole(GUARDIAN_ROLE, guardian);
    }

    /// @notice Create or replace a vault's parameters (via the timelock).
    function setParams(bytes32 vaultKey, Params calldata p) external onlyRole(GOVERNOR_ROLE) {
        _validate(p);
        Vault storage v = _vaults[vaultKey];
        if (v.version == 0) vaultKeys.push(vaultKey);
        v.params = p;
        v.version += 1;
        v.updatedAt = uint64(block.timestamp);
        emit ParamsSet(vaultKey, v.version, p.paramsHash, p.paramsUri);
    }

    /// @notice Stop the keeper from opening anything new on this vault.
    function halt(bytes32 vaultKey) external {
        if (!hasRole(GUARDIAN_ROLE, msg.sender) && !hasRole(GOVERNOR_ROLE, msg.sender)) {
            revert AccessControlUnauthorizedAccount(msg.sender, GUARDIAN_ROLE);
        }
        Vault storage v = _known(vaultKey);
        v.halted = true;
        emit Halted(vaultKey, msg.sender);
    }

    function resume(bytes32 vaultKey) external onlyRole(GOVERNOR_ROLE) {
        Vault storage v = _known(vaultKey);
        v.halted = false;
        emit Resumed(vaultKey);
    }

    // ----------------------------------------------------------------- views

    function params(bytes32 vaultKey) external view returns (Params memory) {
        return _known(vaultKey).params;
    }

    function status(bytes32 vaultKey)
        external
        view
        returns (bytes32 paramsHash, uint32 version, uint64 updatedAt, bool halted)
    {
        Vault storage v = _known(vaultKey);
        return (v.params.paramsHash, v.version, v.updatedAt, v.halted);
    }

    /// @notice What the keeper checks before each cycle.
    function canTrade(bytes32 vaultKey, bytes32 localHash) external view returns (bool) {
        Vault storage v = _vaults[vaultKey];
        return v.version != 0 && !v.halted && v.params.paramsHash == localHash;
    }

    function vaultCount() external view returns (uint256) {
        return vaultKeys.length;
    }

    // -------------------------------------------------------------- internal

    function _known(bytes32 vaultKey) internal view returns (Vault storage v) {
        v = _vaults[vaultKey];
        if (v.version == 0) revert UnknownVault(vaultKey);
    }

    function _validate(Params calldata p) internal pure {
        if (p.subaccountId == 0) revert InvalidParams("subaccountId");
        if (p.depositAsset == address(0)) revert InvalidParams("depositAsset");
        if (p.paramsHash == bytes32(0)) revert InvalidParams("paramsHash");
        if (p.assets.length == 0) revert InvalidParams("assets");
        if (p.strategy == 0 || p.strategy > STRATEGY_PUTS) revert InvalidParams("strategy");
        if (p.maxExposureBps == 0 || p.maxExposureBps > MAX_EXPOSURE_BPS) revert InvalidParams("maxExposureBps");
        bool perps = p.strategy == STRATEGY_PERPS || p.strategy == STRATEGY_PERPS_SHORT;
        if (perps ? p.maxPremiumBps != 0 : (p.maxPremiumBps == 0 || p.maxPremiumBps > MAX_PREMIUM_BPS)) {
            revert InvalidParams("maxPremiumBps");
        }
    }
}
